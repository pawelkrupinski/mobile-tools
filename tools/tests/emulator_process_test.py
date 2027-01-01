"""The emulator command as a whole process over a stub SDK: however it ends, no emulator of its own is left."""
from __future__ import annotations

import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from typing import Callable, List

from mobile_tools import avd
from mobile_tools.config import Emulator

TOOLS = Path(__file__).resolve().parents[1]
IMAGE = "system-images;android-36;google_apis;arm64-v8a"
EMULATOR = """#!/usr/bin/env python3
import os, sys, time
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "started"), "a") as out:
    out.write(f"{os.getpid()}\\n")
time.sleep(120)
"""
ADB = """#!/bin/sh
case "$*" in
    *getprop*) [ -e "$(dirname "$0")/../started" ] && echo 1 ;;  # "booted" once the stub has said its pid
    *date*) date +%s ;;
esac
"""


def alive(pid: int) -> bool:
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(state) and not state.startswith("Z")


class EmulatorProcessTest(unittest.TestCase):
    def setUp(self) -> None:
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.work = Path(scratch.name).resolve()
        self.addCleanup(self.kill_left)
        image = "system-images/android-36/google_apis/arm64-v8a"
        self.write("sdk/emulator/emulator", EMULATOR, 0o755)
        self.write("sdk/platform-tools/adb", ADB, 0o755)
        self.write("sdk/emulator/source.properties", "Pkg.Revision=1\n")
        self.write(f"sdk/{image}/source.properties", "Pkg.Revision=1\n")
        self.write("app/mobile-tools.toml", f'[emulator]\navd = "app"\nsystem_image = "{IMAGE}"\n')
        stamp = avd.stamp(Emulator(avd="app", system_image=IMAGE), "1", "1")
        self.write("home/.android/avd/app.avd/mobile-tools.txt", stamp)
        self.write("home/.android/avd/app.avd/snapshots/clean/snapshot.pb", "saved")

    def write(self, path: str, text: str, mode: int = 0o644) -> None:
        target = self.work / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        target.chmod(mode)

    def started(self) -> List[int]:
        log = self.work / "sdk/started"
        return [int(line) for line in log.read_text().split()] if log.exists() else []

    def kill_left(self) -> None:
        for pid in filter(alive, self.started()):
            os.kill(pid, signal.SIGKILL)

    def start(self, *arguments: str) -> "subprocess.Popen[str]":
        environment = {**os.environ, "HOME": str(self.work / "home"), "ANDROID_HOME": str(self.work / "sdk"),
                       "ANDROID_SDK_ROOT": "", "ANDROID_AVD_HOME": "", "ANDROID_USER_HOME": "",
                       "PYTHONPATH": str(TOOLS)}
        process = subprocess.Popen([sys.executable, "-B", "-m", "mobile_tools", "emulator", *arguments],
                                   env=environment, cwd=self.work / "app", stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, text=True)
        self.addCleanup(process.kill)
        return process

    def ended(self, process: "subprocess.Popen[str]") -> int:
        process.communicate(timeout=60)
        return process.returncode

    def until(self, holds: Callable[[], object], what: str) -> None:
        deadline = time.monotonic() + 30
        while not holds():
            self.assertLess(time.monotonic(), deadline, f"never: {what}")
            time.sleep(0.05)

    def test_the_commands_exit_is_the_exit_and_the_emulator_is_gone(self) -> None:
        self.assertEqual(5, self.ended(self.start("run", "--", "sh", "-c", 'test -n "$ANDROID_SERIAL" && exit 5')))
        self.assertEqual([False], [alive(pid) for pid in self.started()])

    def test_an_interrupted_or_overdue_run_leaves_nothing(self) -> None:
        command = ["--", "sh", "-c", "sleep 60 & echo $! > child; wait"]
        process = self.start("run", *command)
        self.until((self.work / "app/child").exists, "the command started")
        self.until(lambda: (self.work / "app/child").read_text().strip(), "the command wrote its child")
        process.send_signal(signal.SIGINT)
        self.assertEqual(130, self.ended(process))
        grandchild = int((self.work / "app/child").read_text())
        self.until(lambda: not alive(grandchild), "the command's own child ended")
        self.assertEqual(124, self.ended(self.start("run", "--timeout", "2", *command)))
        self.assertEqual([False, False], [alive(pid) for pid in self.started()])

    def test_a_killed_holders_emulator_is_stopped_by_the_next(self) -> None:
        first = self.start("run", "--", "sleep", "20")
        self.until(self.started, "an emulator started")
        orphan = self.started()[0]
        record = self.work / "home/.cache/mobile-tools/emulator.holder"
        self.until(lambda: f"emulator={orphan}\n" in record.read_text(), "the emulator was recorded")
        first.kill()
        first.wait(timeout=30)
        self.assertTrue(alive(orphan))
        self.assertEqual(0, self.ended(self.start("run", "--", "true")))
        self.assertFalse(alive(orphan))

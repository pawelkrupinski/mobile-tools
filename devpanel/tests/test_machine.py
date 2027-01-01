"""What the actions ask of the machine, against a real file system: finding adb, reading devicectl's JSON file, killing a
listener that ignores SIGTERM, and writing the app's Info.plist."""
from __future__ import annotations

import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

from support import CONFIGS, TESTS, ScriptedHost, captured_output, context
import android
import host as host_module
import ios_device
import processes
from test_actions import free_tcp_port, wait_until


def executable(path: Path, mode: int = 0o755) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n")
    path.chmod(mode)
    return str(path)


class AdbTest(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)

    def found(self, **env: str) -> Optional[str]:
        return android.resolve_adb(context(ScriptedHost(), **env), self.root / "app")

    def test_the_override_is_the_only_candidate(self) -> None:
        on_path = executable(self.root / "bin/adb")
        self.assertIsNone(self.found(DEVPANEL_ADB=str(self.root / "missing"), PATH=str(Path(on_path).parent)))

    def test_path_comes_before_any_sdk(self) -> None:
        on_path = executable(self.root / "bin/adb")
        executable(self.root / "sdk/platform-tools/adb")
        self.assertEqual(self.found(PATH=str(Path(on_path).parent), ANDROID_HOME=str(self.root / "sdk")), on_path)

    def test_the_projects_sdk_comes_before_android_home(self) -> None:
        named = executable(self.root / "named/platform-tools/adb")
        executable(self.root / "home/platform-tools/adb")
        (self.root / "app").mkdir()
        (self.root / "app/local.properties").write_text(f"a=1\nsdk.dir={self.root}/named\n")
        self.assertEqual(self.found(ANDROID_HOME=str(self.root / "home")), named)

    def test_a_file_that_cannot_run_is_passed_over(self) -> None:
        executable(self.root / "home/platform-tools/adb", 0o644)
        usable = executable(self.root / "root/platform-tools/adb")
        self.assertEqual(self.found(ANDROID_HOME=str(self.root / "home"), ANDROID_SDK_ROOT=str(self.root / "root")), usable)


class DevicectlJsonTest(unittest.TestCase):
    def ask(self, code: int, written: str) -> Tuple[object, Path]:
        paths: List[Path] = []

        def reply(cmd: Sequence[str]) -> Tuple[int, str]:
            paths.append(Path(cmd[cmd.index("--json-output") + 1]))
            self.assertEqual((list(cmd[:4]), cmd[-1]), (["xcrun", "devicectl", "list", "devices"], "-q"))
            paths[0].write_text(written)
            return code, ""
        found = ios_device.devicectl_json(context(ScriptedHost(reply)), ["list", "devices"])
        return found, paths[0]

    def test_the_written_document_is_read_and_the_file_removed(self) -> None:
        for code, written, expected in ((0, '{"a": 1}', {"a": 1}), (1, '{"a": 1}', None), (0, "not json", None)):
            with self.subTest(code=code, written=written):
                found, path = self.ask(code, written)
                self.assertEqual((found, path.exists()), (expected, False))


class StubbornListenerTest(unittest.TestCase):
    def test_a_listener_that_ignores_sigterm_is_killed(self) -> None:
        port = free_tcp_port()
        server = subprocess.Popen([sys.executable, "-c", (
            "import signal, socket, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); s = socket.socket(); "
            f"s.bind(('127.0.0.1', {port})); s.listen(); time.sleep(60)")])
        self.addCleanup(server.wait)
        self.addCleanup(server.kill)
        real = context(ScriptedHost())
        real.host = host_module.Host()
        self.assertTrue(wait_until(lambda: processes.listeners(real, port)), "test server never listened")
        _, out = captured_output(lambda: processes.free_port(real, port))
        self.assertIn(f"freeing :{port} (killing {server.pid})", out)
        self.assertEqual(server.wait(10), -9)


class BundleTest(unittest.TestCase):
    def test_writes_the_products_plist(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "Info.plist"
            done = subprocess.run([sys.executable, "-B", str(TESTS.parent / "scripts/bundle.py"),
                                   str(CONFIGS / "movies.json"), str(target)], timeout=60, check=False)
            with open(target, "rb") as handle:
                info = plistlib.load(handle)
            self.assertEqual((done.returncode, info["CFBundleIdentifier"]), (0, "dev.kinowo.DevPanel"))
            self.assertEqual(Path(info["DevPanelConfig"]), (CONFIGS / "movies.json").resolve())

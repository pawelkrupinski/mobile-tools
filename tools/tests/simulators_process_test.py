"""The simulators command as a whole process, over stub `xcrun`, `ps` and governor programs: no Simulator is touched."""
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

TOOLS = Path(__file__).resolve().parents[1]
# The devices are the files of dev/, <udid>=<name> holding the state.
XCRUN = """#!/usr/bin/env python3
import json, os, sys
work = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
dev = os.path.join(work, "dev")
verb = sys.argv[2]
named = [f for f in sorted(os.listdir(dev)) if f.split("=")[0] == sys.argv[3]]
if verb == "bootstatus":
    sys.exit(0)
if verb == "list":
    print("a note of simctl's", file=sys.stderr)
    print(json.dumps({"devices": {"iOS 27": [
        {"udid": f.split("=")[0], "name": f.split("=", 1)[1], "state": open(os.path.join(dev, f)).read().strip()}
        for f in sorted(os.listdir(dev))]}}))
else:
    with open(os.path.join(dev, named[0]), "w") as out:
        out.write({"boot": "Booted", "shutdown": "Shutdown"}[verb])
    if verb == "boot":  # a boot has a launchd_sim of its own, with a new pid
        table = os.path.join(work, "ps.txt")
        with open(table) as rows:
            kept = [row for row in rows if "launchd_sim" not in row or sys.argv[3] not in row]
        with open(table, "w") as rows:
            rows.writelines([*kept, f"{os.getpid()} 00:01 /x/Devices/{sys.argv[3]}/launchd_sim\\n"])
"""
PS = """#!/bin/sh
case "$*" in *ppid*) exec /bin/ps "$@" ;; esac
cat "$(dirname "$0")/../ps.txt"
"""
GOVERNOR = """#!/bin/sh
echo "$*" >> "$(dirname "$0")/../governor.log"
while [ -e "$(dirname "$0")/../busy" ]; do sleep 0.05; done
while [ "$1" != -- ]; do shift; done; shift
exec "$@"
"""


class SimulatorsProcessTest(unittest.TestCase):
    def setUp(self) -> None:
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.work = Path(scratch.name).resolve()
        for folder in ("bin", "dev", "app/inner"):
            (self.work / folder).mkdir(parents=True)
        for name, text in (("xcrun", XCRUN), ("ps", PS), ("governor", GOVERNOR)):
            (self.work / "bin" / name).write_text(text)
            (self.work / "bin" / name).chmod(0o755)
        (self.work / "ps.txt").write_text("")
        (self.work / "app/mobile-tools.toml").write_text(
            f'[simulators]\nledger = "{self.work}/ledger"\ngovernor = ["{{root}}/../bin/governor", "--cores", "6", "--"]\n')
        self.device("OWNER", "iPhone 17", "Booted")
        self.device("NEW", "iPhone 16e")

    def device(self, udid: str, name: str, state: str = "Shutdown") -> None:
        (self.work / "dev" / f"{udid}={name}").write_text(state)

    def state(self, udid: str) -> str:
        return next((self.work / "dev").glob(f"{udid}=*")).read_text()

    def start(self, *arguments: str) -> "subprocess.Popen[str]":
        environment = {**os.environ, "PATH": f"{self.work}/bin:{os.environ['PATH']}", "PYTHONPATH": str(TOOLS)}
        return subprocess.Popen([sys.executable, "-B", "-m", "mobile_tools", "simulators", *arguments], env=environment,
                                cwd=self.work / "app/inner", stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)

    def ran(self, *arguments: str) -> int:
        process = self.start(*arguments)
        process.communicate(timeout=60)
        return process.returncode

    def until(self, holds: Callable[[], object], what: str) -> None:
        deadline = time.monotonic() + 30
        while not holds():
            self.assertLess(time.monotonic(), deadline, f"never: {what}")
            time.sleep(0.05)

    def test_what_the_command_booted_is_shut_down_however_it_ends(self) -> None:
        for ending, code in (("", 0), ("; exit 7", 7), ("; kill -TERM $$", 128 + signal.SIGTERM)):
            self.device("NEW", "iPhone 16e")
            with self.subTest(ending):
                self.assertEqual(code, self.ran("run", "--", "bash", "-c", "xcrun simctl boot NEW" + ending))
                self.assertEqual(("Shutdown", "Booted"), (self.state("NEW"), self.state("OWNER")))

    def test_one_another_runs_test_process_names_is_left(self) -> None:
        self.device("OTHER", "iPhone 16 Pro")
        (self.work / "ps.txt").write_text("999999 00:10 xcodebuild test -destination platform=iOS Simulator,id=OTHER\n")
        self.ran("run", "--", "bash", "-c", "xcrun simctl boot NEW; xcrun simctl boot OTHER")
        self.assertEqual(("Shutdown", "Booted"), (self.state("NEW"), self.state("OTHER")))

    def test_a_run_killed_hard_leaves_its_simulator_in_the_ledger(self) -> None:
        process = self.start("run", "--", "bash", "-c", f"echo $$ > '{self.work}/child'; xcrun simctl boot NEW; exec sleep 60")
        try:
            self.until((self.work / "ledger/NEW").exists, "the run claims the Simulator it booted")
        finally:
            process.kill()
            os.kill(int((self.work / "child").read_text()), signal.SIGKILL)  # it holds the run's output open
            process.communicate(timeout=30)
        self.assertEqual("Booted", self.state("NEW"))

    def test_a_busy_governor_makes_the_boot_wait(self) -> None:
        (self.work / "busy").touch()
        process = self.start("run", "--", "bash", "-c", "xcrun simctl boot NEW; cp \"$(echo ../../dev/NEW=*)\" ../../seen")
        self.until((self.work / "governor.log").exists, "the run reaches the governor")
        self.assertEqual("Shutdown", self.state("NEW"))
        (self.work / "busy").unlink()
        process.communicate(timeout=60)
        self.assertEqual(("Booted", "Shutdown"), ((self.work / "seen").read_text(), self.state("NEW")))
        self.assertTrue((self.work / "governor.log").read_text().startswith("--cores 6 -- bash"))

    def destination(self, name: str) -> List[str]:
        self.ran("run", "--", "bash", "-c", 'printf "%s\\n" "$@" > ../../words', "_", "xcodebuild", "-destination",
                 f"platform=iOS Simulator,name={name},OS=latest")
        return (self.work / "words").read_text().splitlines()

    def test_a_destination_naming_a_booted_device_is_pointed_at_it(self) -> None:
        self.assertEqual("platform=iOS Simulator,id=OWNER", self.destination("iPhone 17")[-1])
        self.assertEqual("Booted", self.state("OWNER"))
        self.assertEqual("platform=iOS Simulator,name=iPhone 16e,OS=latest", self.destination("iPhone 16e")[-1])

    def test_a_sweep_takes_only_agents_idle_simulators(self) -> None:
        up = {"OWNER": "3-04:00:00", "OLDRED": "05:00:00", "YOUNGRED": "00:30:00", "BUSY": "09:00:00", "CLAIMED": "1-00:00:00"}
        for udid, name in (("OLDRED", "red33-iPhone17"), ("YOUNGRED", "red34-iPhone17"), ("BUSY", "agent-iPhone"),
                           ("CLAIMED", "iPhone 15")):
            self.device(udid, name, "Booted")
        rows = [f"{number} {age} /x/Devices/{udid}/launchd_sim" for number, (udid, age) in enumerate(up.items(), 1)]
        (self.work / "ps.txt").write_text("\n".join([*rows, "9 09:00:00 xcodebuild test -destination id=BUSY", ""]))
        (self.work / "ledger").mkdir()
        (self.work / "ledger/CLAIMED").write_text("5\n")
        self.ran("sweep", "--dry-run")
        self.assertEqual({"Booted"}, {self.state(udid) for udid in up})
        self.ran("sweep")
        self.assertEqual({"OLDRED", "CLAIMED"}, {udid for udid in up if self.state(udid) == "Shutdown"})
        self.assertFalse((self.work / "ledger/CLAIMED").exists())

    def up_for_hours(self) -> None:
        table = self.work / "ps.txt"
        table.write_text(table.read_text().replace(" 00:01 ", " 05:00:00 "))

    def test_what_an_agent_boots_is_swept_and_the_owners_later_boot_of_it_is_not(self) -> None:
        self.assertEqual(0, self.ran("boot", "iPhone 16e"))
        self.up_for_hours()
        self.ran("sweep")
        self.assertEqual("Shutdown", self.state("NEW"))

        self.ran("boot", "NEW")
        for verb in ("shutdown", "boot"):  # the owner's, by hand: the ledger still has the agent's claim
            subprocess.run([self.work / "bin/xcrun", "simctl", verb, "NEW"], check=True)
        self.up_for_hours()
        self.ran("sweep")
        self.assertTrue((self.work / "ledger/NEW").exists())
        self.assertEqual("Booted", self.state("NEW"))


if __name__ == "__main__":
    unittest.main()

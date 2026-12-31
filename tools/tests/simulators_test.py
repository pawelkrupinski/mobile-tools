from __future__ import annotations

import json
import unittest
from typing import List

from fakes import FakeFiles, FakeRunner, context
from mobile_tools import simulators
from mobile_tools.system import Command, Finished


def listing(*booted: str) -> Finished:
    devices = [{"udid": udid, "name": name, "state": "Booted"} for udid, name in (one.split(":") for one in booted)]
    return Finished(0, json.dumps({"devices": {"ios": devices}}))


class Booting(FakeRunner):
    """The command boots simulator U2: it is listed only once the command has run."""

    def __init__(self) -> None:
        super().__init__()
        self.booted: List[str] = ["U1:iPhone 17"]

    def run(self, command: Command) -> Finished:
        answered = super().run(command)
        if "list" in command.argv:
            return listing(*self.booted)
        if command.argv[0] == "xcodebuild":
            self.booted.append("U2:iPhone 17 Pro")
        return answered


class SimulatorsTest(unittest.TestCase):
    def test_shuts_down_only_what_the_run_booted_and_reuses_a_booted_device(self) -> None:
        runner = Booting()
        ran = simulators.run(context(runner=runner), ["run", "--", "xcodebuild", "-destination", "name=iPhone 17"])
        self.assertEqual(0, ran)
        self.assertIn("xcodebuild -destination platform=iOS Simulator,id=U1", runner.said())
        self.assertEqual(["xcrun simctl shutdown U2"], [said for said in runner.said() if "shutdown" in said])

    def test_the_governor_wraps_the_command(self) -> None:
        runner = FakeRunner()
        simulators.run(context('[simulators]\ngovernor = ["gov", "--"]\n', runner=runner), ["run", "--", "true"])
        self.assertIn("gov -- true", runner.said())

    def test_sweep_takes_an_idle_agent_simulator_and_leaves_the_owners(self) -> None:
        processes = "1 05:00:00 launchd_sim U1\n2 05:00:00 launchd_sim U2\n"
        runner = FakeRunner({"list": listing("U1:iPhone 17", "U2:agent-x"), "ps -axo pid=,etime=": Finished(0, processes)})
        simulators.run(context(files=FakeFiles(), runner=runner), ["sweep"])
        self.assertEqual(["xcrun simctl shutdown U2"], [said for said in runner.said() if "shutdown" in said])

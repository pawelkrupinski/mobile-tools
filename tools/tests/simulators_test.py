from __future__ import annotations

import contextlib
import io
import json
import unittest
from typing import Dict, List, Tuple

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
    def test_etime_is_read_with_its_days_hours_minutes_and_seconds(self) -> None:
        self.assertEqual([5, 65, 3665, 90065], [simulators.seconds(t) for t in ("00:05", "01:05", "01:01:05", "1-01:01:05")])

    def test_a_simulator_claimed_by_a_grandchild_is_the_runs_own(self) -> None:
        tree = "1 0\n2 1\n3 2\n4 9\n"
        claims = "3 00:05 xcodebuild -destination id=MINE\n4 00:05 xcodebuild -destination id=OTHERS\n"
        self.assertEqual(["MINE"], simulators.unclaimed_by_others(["MINE", "OTHERS"], tree, claims.splitlines(), 1))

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

    def test_the_command_runs_where_the_caller_stands_under_the_products_governor(self) -> None:
        runner = FakeRunner()
        simulators.run(context('[simulators]\ngovernor = ["{root}/gov-run", "--"]\n', runner=runner), ["run", "--", "make"])
        ran = next(command for command in runner.commands if "make" in command.argv)
        self.assertEqual((["/repo/gov-run", "--", "make"], "/repo/here"), (list(ran.argv), ran.directory))

    def test_only_the_first_dashes_are_the_tools_own(self) -> None:
        self.assertEqual((simulators.Action.RUN, ["a", "--", "b"]), simulators.asked(["run", "--", "a", "--", "b"]))
        self.assertEqual(simulators.Action.USAGE, simulators.asked(["run", "--"])[0])

    def test_a_sweep_says_how_many_it_shut_down_and_a_dry_one_shuts_none(self) -> None:
        # agentctl reads "<n> agent Simulator(s) shut down"
        processes = Finished(0, "2 05:00:00 launchd_sim U2\n")
        for arguments, said, shut in (
                (["sweep"], ["simulators: shutting down U2 (agent-x up 5 h, an agent's)",
                             "simulators: 1 agent Simulator(s) shut down"], 1),
                (["sweep", "--dry-run"], ["simulators: would shut down agent-x U2 (up 5 h)",
                                          "simulators: 1 agent Simulator(s) to shut down"], 0),
                (["sweep", "--idle-hours", "6"], ["simulators: 0 agent Simulator(s) shut down"], 0)):
            runner = FakeRunner({"list": listing("U2:agent-x"), "ps -axo pid=,etime=": processes})
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                simulators.run(context(runner=runner), arguments)
            self.assertEqual(said, out.getvalue().splitlines())
            self.assertEqual(shut, sum("simctl shutdown" in words for words in runner.said()))

    def boot(self, wanted: str, answers: Dict[str, Finished]) -> Tuple[int, str, str, FakeRunner, FakeFiles]:
        devices = [{"udid": udid, "name": name, "state": state} for udid, name, state in (
            ("U1", "iPhone 17", "Booted"), ("U2", "iPhone 16e", "Shutdown"), ("U3", "Twin", "Shutdown"), ("U4", "Twin", "Shutdown"))]
        runner = FakeRunner({"simctl list": Finished(0, json.dumps({"devices": {"ios": devices}})), **answers})
        files, out, errors = FakeFiles(), io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(errors):
            code = simulators.run(context('[simulators]\nledger = "/ledger"\n', files, runner), ["boot", wanted])
        return code, out.getvalue(), errors.getvalue(), runner, files

    def test_a_booted_simulator_is_claimed_by_its_boot_and_waited_for(self) -> None:
        code, out, _, runner, files = self.boot("iPhone 16e", {"ps -axo pid=,etime=": Finished(0, "77 00:01 launchd_sim /U2/\n")})
        self.assertEqual((0, "U2\n", {"/ledger/U2": b"77\n"}), (code, out, files.contents))
        self.assertEqual(["xcrun simctl boot U2", "xcrun simctl bootstatus U2"], [said for said in runner.said() if "simctl boot" in said])

    def test_a_shell_that_only_mentions_the_simulator_is_not_its_boot(self) -> None:
        shell = "50 09:00:00 /bin/zsh -c ps | grep launchd_sim | grep U2"
        self.assertEqual("77", simulators.boot_of("U2", [shell, "77 00:01 launchd_sim /Devices/U2/x"]))
        self.assertIsNone(simulators.boot_of("U2", [shell]))
        self.assertIsNone(simulators.idle_for("U2", [shell]))

    def test_one_already_up_is_named_and_left_unclaimed(self) -> None:
        code, out, _, runner, files = self.boot("U1", {})
        self.assertEqual((0, "U1\n", {}, 1), (code, out, files.contents, len(runner.said())))

    def test_a_boot_that_cannot_be_said_to_be_the_agents_fails_and_claims_nothing(self) -> None:
        for wanted, answers, why in (
                ("Nothing", {}, "0 Simulators are called Nothing: see xcrun simctl list devices"),
                ("Twin", {}, "2 Simulators are called Twin: U3 U4"),
                ("U2", {"simctl boot U2": Finished(149, "current state: Booted\n")}, "U2 did not boot: current state: Booted"),
                ("U2", {}, "U2 is booted but could not be claimed: no launchd_sim of its is running")):
            with self.subTest(why):
                code, out, errors, _, files = self.boot(wanted, answers)
                self.assertEqual((2, "", f"simulators: {why}\n", {}), (code, out, errors, files.contents))

    def test_one_that_does_not_finish_its_boot_stays_claimed(self) -> None:
        code, out, errors, _, files = self.boot("U2", {
            "ps -axo pid=,etime=": Finished(0, "77 00:01 launchd_sim /U2/\n"), "bootstatus": Finished(1, "timed out\n")})
        self.assertEqual((2, "", "simulators: U2 did not finish its boot: timed out\n"), (code, out, errors))
        self.assertEqual({"/ledger/U2": b"77\n"}, files.contents)

    def test_boot_takes_one_simulator(self) -> None:
        self.assertEqual([simulators.Action.USAGE] * 2, [simulators.asked(words)[0] for words in (["boot"], ["boot", "a", "b"])])

    def test_a_mistyped_option_shuts_nothing_down(self) -> None:
        runner = FakeRunner()
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as ended:
            simulators.run(context(runner=runner), ["sweep", "--dryrun"])
        self.assertEqual((2, []), (ended.exception.code, runner.said()))

"""The emulator command over an in-memory SDK: what is started, prepared, refused and stopped."""
from __future__ import annotations

import contextlib
import io
import signal
import unittest
from typing import List, Optional

from fakes import FakeChild, FakeFiles, FakeHost, FakeRunner, context
from mobile_tools import avd, emulator
from mobile_tools.system import Command, Finished

SDK = "/sdk"
IMAGE = "system-images;android-36;google_apis;arm64-v8a"
TOML = f'[emulator]\navd = "app"\nsystem_image = "{IMAGE}"\n'
AVD = "/home/.android/avd/app.avd"


class Process(FakeChild):
    """Runs for `running_for` polls, each a second of the host's time, unless signalled."""

    def __init__(self, host: FakeHost, code: int, running_for: int) -> None:
        super().__init__(code, running_for)
        self.host = host
        self.signals: List[int] = []

    def wait_up_to(self, seconds: float) -> Optional[int]:
        status = super().wait_up_to(seconds)
        if status is None:
            self.host.sleep(seconds)
        return status

    def send_signal(self, number: int) -> None:
        self.signals.append(number)
        self.running_for = 0


class Android(FakeRunner):
    """adb, ps and the emulator. A load fails while `unloadable` is above zero."""

    def __init__(self, files: FakeFiles, host: FakeHost, code: int = 0, command_polls: int = 0) -> None:
        super().__init__()
        self.files, self.host, self.code, self.command_polls = files, host, code, command_polls
        self.emulators: List[Process] = []
        self.commands_child = Process(host, code, command_polls)
        self.commanded: Optional[Command] = None
        self.unloadable = 0

    def run(self, command: Command) -> Finished:
        self.commands.append(command)
        words = " ".join(command.argv)
        if "snapshot save" in words:
            self.files.write_text(f"{AVD}/snapshots/clean/snapshot.pb", "saved")
            return Finished(0, "OK\n")
        if "getprop" in words:  # no answer from one that has exited
            return Finished(0, "1\n") if self.emulators[-1].running_for > 0 else Finished(1)
        if "date" in words:
            return Finished(0, f"{int(self.host.now())}\n")
        if words.startswith("ps -o time="):
            return Finished(0, "0:01.00\n")
        return Finished(0)

    def start(self, command: Command) -> FakeChild:
        self.commands.append(command)
        if not command.argv[0].endswith("/emulator"):
            self.commanded = command
            self.commands_child = Process(self.host, self.code, self.command_polls)
            return self.commands_child
        dies = "-read-only" in command.argv and self.unloadable > 0
        if dies:
            self.unloadable -= 1
            self.files.write_text(command.log, f"WARNING | {avd.LOAD_FAILED} 'clean'\n")
        self.emulators.append(Process(self.host, 0, 0 if dies else 10**9))
        return self.emulators[-1]

    def started(self) -> List[str]:
        return ["load" if "-read-only" in command.argv else "boot"
                for command in self.commands if command.argv[0].endswith("/emulator")]


class Machine:
    def __init__(self, toml: str = TOML, code: int = 0, command_polls: int = 0, lock_free_at: float = 0.0) -> None:
        self.files = FakeFiles({f"{SDK}/platform-tools/adb": "", f"{SDK}/emulator/emulator": "",
                                f"{SDK}/emulator/source.properties": "Pkg.Revision=37.3.10\n",
                                f"{SDK}/system-images/android-36/google_apis/arm64-v8a/source.properties": "Pkg.Revision=7\n"})
        self.host = FakeHost(lock_free_at)
        self.android = Android(self.files, self.host, code, command_polls)
        self.context = context(toml, self.files, self.android, {"HOME": "/home", "ANDROID_HOME": SDK})
        self.said = ""

    def run(self, *arguments: str) -> int:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = emulator.run(self.context, self.host, arguments)
        self.said = out.getvalue()
        return code


class RunTest(unittest.TestCase):
    def test_the_first_run_prepares_then_loads_and_gives_the_command_the_serial(self) -> None:
        machine = Machine(code=7)
        self.assertEqual(7, machine.run("run", "--reverse", "51871", "--", "./tests", "--", "-x"))
        self.assertEqual(["boot", "load"], machine.android.started())
        command = machine.android.commanded
        assert command is not None
        self.assertEqual(["./tests", "--", "-x"], list(command.argv))
        self.assertEqual("emulator-5600", command.environment["ANDROID_SERIAL"])
        self.assertIn(f"{SDK}/platform-tools:", command.environment["PATH"])
        self.assertIn(f"{SDK}/platform-tools/adb -s emulator-5600 reverse tcp:51871 tcp:51871", machine.android.said())
        self.assertEqual([[signal.SIGTERM], [signal.SIGTERM]], [child.signals for child in machine.android.emulators])
        self.assertEqual(set(), machine.host.locked)
        self.assertFalse(machine.files.is_file("/home/.cache/mobile-tools/emulator.holder"))

    def test_a_saved_state_is_loaded_without_a_boot_until_the_emulator_changes(self) -> None:
        machine = Machine()
        machine.run("prepare")
        machine.run("run", "--", "true")
        self.assertEqual(["boot", "load"], machine.android.started())
        machine.files.write_text(f"{SDK}/emulator/source.properties", "Pkg.Revision=38.0.0\n")
        self.assertEqual(0, machine.run("run", "--", "true"))
        self.assertEqual(["boot", "load", "boot", "load"], machine.android.started())
        self.assertIn("stale (changed since it was saved: emulator)", machine.said)

    def test_a_state_that_no_longer_loads_is_rebuilt_once(self) -> None:
        machine = Machine()
        machine.run("prepare")
        machine.android.unloadable = 1
        self.assertEqual(0, machine.run("run", "--", "true"))
        self.assertEqual(["boot", "load", "boot", "load"], machine.android.started())
        self.assertIn("no longer loads", machine.said)
        machine.android.unloadable = 2
        self.assertEqual(2, machine.run("run", "--", "true"))
        self.assertIn("does not load either", machine.said)

    def test_the_animation_scales_follow_the_config(self) -> None:
        for toml, scale in ((TOML, "0"), (TOML + 'animations = "on"\n', "1")):
            machine = Machine(toml)
            machine.run("prepare")
            self.assertIn(f"{SDK}/platform-tools/adb -s emulator-5600 shell settings put global "
                          f"animator_duration_scale {scale}", machine.android.said())

    def test_a_command_past_its_time_is_stopped_with_the_emulator(self) -> None:
        machine = Machine(command_polls=10**9)
        self.assertEqual(124, machine.run("run", "--timeout", "500", "--", "sleep"))
        self.assertEqual([signal.SIGTERM], machine.android.emulators[-1].signals)
        self.assertEqual([signal.SIGTERM], machine.android.commands_child.signals)

    def test_an_interrupt_stops_what_was_started(self) -> None:
        machine = Machine()
        machine.host.signal_at = 5.0  # during the calm wait of the preparation
        self.assertEqual(130, machine.run("run", "--", "true"))
        self.assertEqual([[signal.SIGTERM]], [child.signals for child in machine.android.emulators])
        self.assertIsNone(machine.android.commanded)
        self.assertEqual(set(), machine.host.locked)


class RefusedTest(unittest.TestCase):
    def test_an_avd_someone_else_made_is_left_alone(self) -> None:
        for arguments in (("prepare",), ("run", "--", "true")):
            machine = Machine()
            machine.files.write_text(f"{AVD}/config.ini", "theirs")
            self.assertEqual(2, machine.run(*arguments))
            self.assertEqual("theirs", machine.files.read_bytes(f"{AVD}/config.ini").decode())
            self.assertEqual([], machine.android.started())

    def test_what_is_not_installed_is_named_and_nothing_downloaded(self) -> None:
        machine = Machine(TOML.replace("android-36", "android-99"))
        self.assertEqual(2, machine.run("prepare"))
        self.assertIn('sdkmanager "system-images;android-99;google_apis;arm64-v8a"', machine.said)
        self.assertEqual([], machine.android.commands)

    def test_not_configured(self) -> None:
        self.assertEqual(3, Machine("").run("prepare"))

    def test_a_second_run_waits_for_the_first_and_gives_up_naming_it(self) -> None:
        machine = Machine(lock_free_at=10**9)
        machine.files.write_text("/home/.cache/mobile-tools/emulator.holder", avd.Holder(9, "app for /x").text())
        self.assertEqual(2, machine.run("run", "--wait", "120", "--", "true"))
        self.assertIn("pid 9 (app for /x) still holds the emulator after 120 s", machine.said)
        self.assertEqual([], machine.android.started())

    def test_a_run_without_a_command_is_a_usage_error(self) -> None:
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            Machine().run("run")

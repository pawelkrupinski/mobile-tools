"""Test doubles and helpers: the scripted Host seam, scripted adb / devicectl replies, config loading."""
from __future__ import annotations

import contextlib
import copy
import io
import json
import sys
from pathlib import Path
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Tuple, TypeVar, cast

TESTS = Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS.parent / "scripts"))

import config  # noqa: E402
import devpanel  # noqa: E402
import host as host_module  # noqa: E402

FIXTURES = TESTS / "fixtures"
CONFIGS = TESTS / "configs"
IPHONE_15, IPHONE_17, IPAD = ("00008130-000000000000001A", "00008150-000000000000002B",
                              "00008142-000000000000003C")
# resolve_adb only accepts an executable file; the scripted host never runs it.
STAND_IN_ADB = "/bin/sh"

Json = Dict[str, object]
T = TypeVar("T")
Reply = Callable[[Sequence[str]], Tuple[int, str]]


def fixture(name: str) -> Json:
    return cast(Json, json.loads((FIXTURES / name).read_text()))


class Exec(Exception):
    """Raised by ScriptedHost.exec: a real exec never returns either."""


class ScriptedHost(host_module.Host):
    def __init__(self, reply: Optional[Reply] = None, lan_ip: str = "192.168.1.20") -> None:
        self.reply: Reply = reply or (lambda cmd: (0, ""))
        self.address = lan_ip
        self.ran: List[List[str]] = []
        self.run_dirs: List[Optional[Path]] = []
        self.captured: List[List[str]] = []
        self.execed: Optional[Tuple[Path, List[str]]] = None
        self.relayed: Optional[Tuple[Path, List[str], str, int]] = None
        self.exported: Dict[str, str] = {}
        self.sleeps = 0
        self.calls: List[List[str]] = []  # run and capture, in order

    def run(self, cmd: Sequence[str], cwd: Optional[Path] = None) -> int:
        self.calls.append(list(cmd))
        self.ran.append(list(cmd))
        self.run_dirs.append(cwd)
        return self.reply(cmd)[0]

    def capture(self, cmd: Sequence[str], cwd: Optional[Path] = None, stdin: str = "") -> Tuple[int, str]:
        self.calls.append(list(cmd))
        self.captured.append(list(cmd))
        return self.reply(cmd)

    def exec(self, cwd: Path, cmd: Sequence[str]) -> None:
        self.execed = (cwd, list(cmd))
        raise Exec()

    def run_with_relay(self, cwd: Path, cmd: Sequence[str], lan_ip: str, port: int) -> int:
        self.relayed = (cwd, list(cmd), lan_ip, port)
        return 0

    def export(self, values: Mapping[str, str]) -> None:
        self.exported.update(values)

    def lan_ip(self) -> str:
        return self.address

    def sleep(self, seconds: float) -> None:
        self.sleeps += 1
        if self.sleeps > 50:
            raise AssertionError("still polling after 50 sleeps — would hang forever")


def context(host: ScriptedHost, root: Path = Path("/repo"), config_dir: Path = Path("/cfg"), /,
            **env: str) -> host_module.Context:
    return host_module.Context(host=host, env={"PATH": "", **env}, repo_root=root, config_dir=config_dir)


def captured_output(call: Callable[[], object]) -> Tuple[Optional[object], str]:
    """(the call's result, or None when it exec'd; everything it printed)."""
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
        try:
            result: Optional[object] = call()
        except Exec:
            result = None
    return result, out.getvalue()


def press(ctx: host_module.Context, name: str, button: str, variant: str = "") -> Tuple[Optional[object], str]:
    """Run one button of a checked-in test config, as the panel would."""
    cfg = config.load(CONFIGS / f"{name}.json")
    return captured_output(lambda: devpanel.run_button(ctx, cfg, button, variant))


def devicectl(devices: Optional[Json] = None, lock_states: Sequence[Optional[Json]] = (),
              other: Optional[Reply] = None) -> Reply:
    """Replies like devicectl: `list devices` writes `devices`, each `lockState` call writes the next of
    `lock_states` (None = the call fails, as for an unreachable phone), and the last state repeats."""
    states = list(lock_states)

    def reply(cmd: Sequence[str]) -> Tuple[int, str]:
        if list(cmd[:2]) == ["xcrun", "devicectl"] and "--json-output" in cmd:
            doc = devices if list(cmd[2:4]) == ["list", "devices"] else (
                states.pop(0) if len(states) > 1 else states[0])
            if doc is None:
                return 1, "ERROR: The device is not able to fulfill the requested usage assertion"
            Path(cmd[cmd.index("--json-output") + 1]).write_text(json.dumps(doc))
            return 0, ""
        return other(cmd) if other else (0, "")
    return reply


def with_transports(**by_udid: Optional[str]) -> Json:
    """The real capture with some devices' transportType overridden (None drops it)."""
    doc = copy.deepcopy(fixture("devicectl-list-devices.json"))
    names = {"IPHONE_15": IPHONE_15, "IPHONE_17": IPHONE_17, "IPAD": IPAD}
    result = cast(Json, doc["result"])
    for device in cast(List[Dict[str, Json]], result["devices"]):
        for name, value in by_udid.items():
            if device["hardwareProperties"]["udid"] == names[name]:
                device["connectionProperties"].pop("transportType", None)
                if value:
                    device["connectionProperties"]["transportType"] = value
    return doc


UNLOCKED: Json = {"result": {"passcodeRequired": True, "unlockedSinceBoot": True}}
LOCKED_SINCE_BOOT: Json = {"result": {"passcodeRequired": True, "unlockedSinceBoot": False}}
# Verbatim from a real `devicectl device process launch` against a locked iPhone.
LAUNCH_LOCKED = ('The request was denied by service delegate (SBMainWorkspace) for reason: Locked '
                 '("Unable to launch dev.kinowo.Kinowo because the device was not, or could not be, '
                 'unlocked"). BSErrorCodeDescription = Locked')


def _next(queue: List[T]) -> T:
    """The next scripted answer; the last one repeats."""
    return queue.pop(0) if len(queue) > 1 else queue[0]


def _listing(listing: str) -> str:
    rows = [line.split(None, 1) for line in listing.splitlines() if line]
    return "List of devices attached\n" + "".join(f"{serial}\t{state}\n" for serial, state in rows)


def adb(devices: object, dumpsys: Sequence[str] = ("mKeyguardShowing=false",),
        bare_shell_error: bool = False, install: Sequence[Tuple[int, str]] = ((0, "Success"),)) -> Reply:
    """Replies like adb: `devices` lists `devices` (one "serial state" per line; a list means successive
    calls), `shell dumpsys` answers the next of `dumpsys`, `install` the next of `install`."""
    listings = [devices] if isinstance(devices, str) else list(cast(List[str], devices))
    screens = list(dumpsys)
    installs = list(install)

    def reply(cmd: Sequence[str]) -> Tuple[int, str]:
        args = list(cmd[1:])
        if args == ["devices"]:
            return 0, _listing(_next(listings))
        if args[:1] == ["-s"]:
            args = args[2:]
        elif bare_shell_error and args[:1] == ["shell"]:
            return 1, "adb: more than one device/emulator"
        if args[:2] == ["shell", "dumpsys"]:
            return 0, _next(screens)
        return _next(installs) if args[:1] == ["install"] else (0, "")
    return reply

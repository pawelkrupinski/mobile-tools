"""simulators boot <udid|name> | run -- <command...> | sweep [--idle-hours H] [--dry-run]: shut down what agents boot.

An agent or a tool boots an iOS Simulator through `boot` or `run`, never by `xcrun simctl boot`: both write the ledger, a
file per Simulator naming the boot it is of (its launchd_sim's pid). Booted again, by anybody, it is no longer claimed.
`boot` prints the udid once the Simulator is up; one already booted is left as it is, unclaimed.

`run` shuts down, on any exit, the Simulators that came up while the command ran and that no other test process names;
a `-destination name=N` whose device is already booted is pointed at it, so nothing boots. `sweep` shuts down booted
Simulators of an agent (name `agent-`, `red<N>-`, `fixer<N>-`, or this boot in the ledger) idle for H hours (default 2); one the
owner booted by hand is never one."""
from __future__ import annotations

import argparse
import enum
import json
import os
import re
import signal
import sys
from dataclasses import dataclass
from functools import partial
from types import FrameType
from typing import Any, Dict, List, Mapping, Optional, Sequence, Set, Tuple, cast

from mobile_tools.context import Context
from mobile_tools.system import Child, Command, Stream, exit_status, text_of

AGENT_NAME = re.compile(r"^(agent|red\d+|fixer\d*)-", re.IGNORECASE)
TEST_PROCESS = re.compile(r"xcodebuild|xctest|XCTRunner")
POLL_SECONDS = 1.0
ANSWER_SECONDS = 60.0  # simctl can hang
BOOT_SECONDS = 600.0   # a first boot on a busy machine


def _devices_in(listing: str) -> List[Dict[str, str]]:
    """Every Simulator `simctl list devices -j` says."""
    parsed = cast(Dict[str, Any], json.loads(listing or "{}"))
    runtimes = cast(Dict[str, List[Dict[str, str]]], parsed.get("devices", {}))
    return [device for devices in runtimes.values() for device in devices]


def booted_in(listing: str) -> Dict[str, str]:
    """{udid: name} of the booted ones."""
    return {device["udid"]: device.get("name", "") for device in _devices_in(listing) if device.get("state") == "Booted"}


def called(listing: str, wanted: str) -> List[str]:
    """The udids of the Simulators `wanted` is the udid or the name of: several when two runtimes have the name."""
    return [device["udid"] for device in _devices_in(listing) if wanted in (device["udid"], device.get("name"))]


def seconds(elapsed: str) -> int:
    """ps etime ([[dd-]hh:]mm:ss) in seconds."""
    days, _, clock = elapsed.rpartition("-")
    total = 0
    for part in clock.split(":"):
        total = total * 60 + int(part)
    return total + (int(days) * 86400 if days else 0)


def reuse_booted(command: Sequence[str], devices: Dict[str, str]) -> List[str]:
    by_name = {name: udid for udid, name in sorted(devices.items())}
    out: List[str] = []
    for index, word in enumerate(command):
        named = re.search(r"(?:^|,)name=([^,]+)", word) if index and command[index - 1] == "-destination" else None
        if named and "id=" not in word and named.group(1) in by_name:
            word = f"platform=iOS Simulator,id={by_name[named.group(1)]}"
        out.append(word)
    return out


def _is_launchd(words: str) -> bool:
    """Whether the program run is launchd_sim: a shell whose command line only mentions it is not."""
    return os.path.basename(words.split(None, 1)[0]) == "launchd_sim" if words.strip() else False


def _rows_naming(udid: str, processes: Sequence[str]) -> List[List[str]]:
    """[pid, etime, args] of each process whose line has the udid."""
    return [(line.split(None, 2) + ["", ""])[:3] for line in processes if udid in line]


def boot_of(udid: str, processes: Sequence[str]) -> Optional[str]:
    """The pid of the Simulator's launchd_sim, which lives as long as the boot does; None when it is not running."""
    return next((pid for pid, _, words in _rows_naming(udid, processes) if _is_launchd(words)), None)


def idle_for(udid: str, processes: Sequence[str]) -> Optional[int]:
    """Seconds the Simulator has been up with no test process naming it; None when one does, or it is not running."""
    rows = _rows_naming(udid, processes)
    ages = [seconds(elapsed) for _, elapsed, words in rows if _is_launchd(words)]
    used = any(TEST_PROCESS.search(words) for _, _, words in rows if not _is_launchd(words))
    return None if used or not ages else ages[0]


def idle_agent(udid: str, name: str, ledger: Mapping[str, str], processes: Sequence[str],
               idle_hours: float) -> Optional[int]:
    """Seconds an agent's Simulator has been up once idle past `idle_hours`; None for any other. `ledger` is {udid: boot}:
    a claim on an earlier boot says nothing of this one, which may be the owner's."""
    claimed = udid in ledger and ledger[udid] == boot_of(udid, processes)
    if not (AGENT_NAME.match(name) or claimed):
        return None
    age = idle_for(udid, processes)
    return age if age is not None and age >= idle_hours * 3600 else None


def _captured(context: Context, *argv: str) -> str:
    done = context.runner.run(Command(argv, context.root, Stream.ANSWER, timeout=ANSWER_SECONDS))
    return done.output if done.code == 0 else ""


def _listing(context: Context) -> str:
    return _captured(context, "xcrun", "simctl", "list", "devices", "-j")


def _booted(context: Context) -> Dict[str, str]:
    return booted_in(_listing(context))


def _processes(context: Context) -> List[str]:
    return _captured(context, "ps", "-axo", "pid=,etime=,args=").splitlines()


def _ledger(context: Context) -> str:
    return context.config.simulators.ledger.replace("~", context.environment.get("HOME", "~"), 1)


def _shutdown(context: Context, udid: str, why: str) -> None:
    print(f"simulators: shutting down {udid} ({why})", flush=True)
    _captured(context, "xcrun", "simctl", "shutdown", udid)
    context.files.remove(os.path.join(_ledger(context), udid))


def _tree(table: str, root: int) -> Set[int]:
    """The pids under `root` (itself included), from `pid ppid` lines."""
    pairs = [(int(fields[0]), int(fields[1])) for fields in (line.split() for line in table.splitlines())
             if len(fields) == 2]
    tree = {root}
    while True:
        more = {pid for pid, parent in pairs if parent in tree} - tree
        if not more:
            return tree
        tree |= more


def unclaimed_by_others(fresh: Sequence[str], tree_table: str, processes: Sequence[str], child: int) -> List[str]:
    """Of `fresh`, those no test process outside the command's own tree names."""
    tree = _tree(tree_table, child)
    foreign = [line for line in processes
               if TEST_PROCESS.search(line) and int(line.split()[0]) not in tree]
    return [udid for udid in fresh if not any(udid in line for line in foreign)]


def _forward(child: Child) -> None:
    def handler(number: int, _frame: Optional[FrameType]) -> None:
        child.send_signal(number)

    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, handler)


def _await(context: Context, child: Child, before: Set[str]) -> int:
    status = child.wait_up_to(POLL_SECONDS)
    while status is None:
        _claim(context, before, child.pid)  # as they boot: a killed run's are still swept
        status = child.wait_up_to(POLL_SECONDS)
    return status


def _shutdown_booted(context: Context, command: str, booted: Tuple[str, str]) -> None:
    _shutdown(context, booted[0], f"{booted[1]} was booted by `{command}`")


def _release(context: Context, before: Set[str], child: int, command: str) -> None:
    list(map(partial(_shutdown_booted, context, command), _claim(context, before, child).items()))


def _governor(context: Context) -> List[str]:
    return [word.replace("{root}", context.root) for word in context.config.simulators.governor]


def _run_command(context: Context, command: Sequence[str]) -> int:
    devices = _booted(context)
    child = context.runner.start(Command([*_governor(context), *reuse_booted(command, devices)], context.directory))
    _forward(child)
    try:
        return exit_status(_await(context, child, set(devices)))
    finally:
        _release(context, set(devices), child.pid, command[0])


def _mark(context: Context, processes: Sequence[str], udid: str) -> bool:
    """Claims the Simulator's present boot; False when it has none to claim."""
    boot = boot_of(udid, processes)
    if boot is not None:
        context.files.write_text(os.path.join(_ledger(context), udid), f"{boot}\n")
    return boot is not None


def _claim(context: Context, before: Set[str], child: int) -> Dict[str, str]:
    """Writes into the ledger each Simulator booted since `before` that is this run's; returns them."""
    after = _booted(context)
    fresh = sorted(set(after) - before)
    if not fresh:
        return {}
    processes = _processes(context)
    ours = unclaimed_by_others(fresh, _captured(context, "ps", "-axo", "pid=,ppid="), processes, child)
    list(map(partial(_mark, context, processes), ours))
    return {udid: after[udid] for udid in ours}


def _refused(why: str) -> int:
    print(f"simulators: {why}", file=sys.stderr)
    return 2


def _boot(context: Context, arguments: Sequence[str]) -> int:
    wanted, listing = arguments[0], _listing(context)
    found = called(listing, wanted)
    if len(found) != 1:
        return _refused(f"{len(found)} Simulators are called {wanted}: {' '.join(found) or 'see xcrun simctl list devices'}")
    return _up(found[0]) if found[0] in booted_in(listing) else _boot_and_claim(context, found[0])


def _up(udid: str) -> int:
    print(udid, flush=True)
    return 0


def _boot_and_claim(context: Context, udid: str) -> int:
    """Claimed before the wait, so that one whose boot is cut short is still swept."""
    booted = context.runner.run(Command(("xcrun", "simctl", "boot", udid), context.root, Stream.CAPTURED, timeout=BOOT_SECONDS))
    if booted.code != 0:  # somebody else's boot came first, or there is none
        return _refused(f"{udid} did not boot: {booted.output.strip()}")
    if not _mark(context, _processes(context), udid):
        return _refused(f"{udid} is booted but could not be claimed: no launchd_sim of its is running")
    waited = context.runner.run(Command(("xcrun", "simctl", "bootstatus", udid), context.root, Stream.CAPTURED, timeout=BOOT_SECONDS))
    return _up(udid) if waited.code == 0 else _refused(f"{udid} did not finish its boot: {waited.output.strip()}")


@dataclass(frozen=True)
class Due:
    """An agent's Simulator idle past the bound, and the seconds it has been up."""
    udid: str
    name: str
    age: int


class Mode(enum.Enum):
    SHUT_DOWN = "shut down"
    ONLY_SAY = "to shut down"


@dataclass(frozen=True)
class SweepRequest:
    idle_hours: float
    mode: Mode


def sweep_request(arguments: Sequence[str]) -> SweepRequest:
    """The sweep's options; one it does not know ends the program, so a mistyped --dry-run shuts nothing down."""
    parser = argparse.ArgumentParser(prog="simulators sweep")
    parser.add_argument("--idle-hours", type=float, default=2.0)
    parser.add_argument("--dry-run", dest="mode", action="store_const", const=Mode.ONLY_SAY, default=Mode.SHUT_DOWN)
    options = parser.parse_args(arguments)
    return SweepRequest(options.idle_hours, options.mode)


def due_for_sweep(booted: Mapping[str, str], ledger: Mapping[str, str], processes: Sequence[str],
                  idle_hours: float) -> List[Due]:
    ages = {udid: idle_agent(udid, name, ledger, processes, idle_hours) for udid, name in booted.items()}
    return [Due(udid, booted[udid], age) for udid, age in ages.items() if age is not None]


def _take(context: Context, mode: Mode, due: Due) -> None:
    up = f"up {due.age // 3600} h"
    if mode is Mode.ONLY_SAY:
        print(f"simulators: would shut down {due.name} {due.udid} ({up})")
    else:
        _shutdown(context, due.udid, f"{due.name} {up}, an agent's")


def _sweep(context: Context, arguments: Sequence[str]) -> int:
    request = sweep_request(arguments)
    ledger = {os.path.basename(path): text_of(context.files, path).strip() for path in context.files.under(_ledger(context))}
    due = due_for_sweep(_booted(context), ledger, _processes(context), request.idle_hours)
    list(map(partial(_take, context, request.mode), due))
    print(f"simulators: {len(due)} agent Simulator(s) {request.mode.value}")
    return 0


def _usage(context: Context, arguments: Sequence[str]) -> int:
    print("usage: simulators boot <udid|name> | run -- <command...> | sweep [--idle-hours H] [--dry-run]")
    return 2


class Action(enum.Enum):
    BOOT = "boot"
    RUN = "run"
    SWEEP = "sweep"
    USAGE = "usage"


def asked(arguments: Sequence[str]) -> Tuple[Action, List[str]]:
    """What the words ask for, with the words that action takes (`run`'s command without its `--`)."""
    if arguments[:1] == ["sweep"]:
        return Action.SWEEP, list(arguments[1:])
    if arguments[:1] == ["boot"] and len(arguments) == 2:
        return Action.BOOT, list(arguments[1:])
    command = list(arguments[1:]) if arguments[:1] == ["run"] else []
    command = command[1:] if command[:1] == ["--"] else command  # a later `--` is the command's own
    return (Action.RUN if command else Action.USAGE), command


ACTIONS = {Action.BOOT: _boot, Action.RUN: _run_command, Action.SWEEP: _sweep, Action.USAGE: _usage}


def run(context: Context, arguments: Sequence[str]) -> int:
    action, words = asked(list(arguments))
    return ACTIONS[action](context, words)

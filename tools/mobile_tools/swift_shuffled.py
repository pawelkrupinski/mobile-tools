"""swift-shuffled <seed>: every `swift test` case ALONE, in the seed's order. XCTest runs a process's tests in name order,
so a case that passes only because another ran first, or because of what one left on disk, looks healthy forever.
SWIFTPM_FLAGS: words added to every swift invocation."""
from __future__ import annotations

import re
from functools import partial
from itertools import filterfalse
from typing import List, Sequence

from mobile_tools.context import Context
from mobile_tools.seeded_order import Outcome, report, seeded_order
from mobile_tools.system import Command, Finished, Stream

REGEX_OPERATOR = re.compile(r"([.\[\\*^$()+?{}|])")
EXECUTED = re.compile(r"Executed ([0-9]+) tests?|Test run with ([0-9]+) tests?")


def exact_pattern(test: str) -> str:
    return "^" + REGEX_OPERATOR.sub(r"\\\1", test) + "$"


def executed_total(log: str) -> int:
    """How many tests ran: XCTest's last tally plus swift-testing's."""
    xctest = [int(found[0]) for found in EXECUTED.findall(log) if found[0]]
    testing = [int(found[1]) for found in EXECUTED.findall(log) if found[1]]
    return (xctest[-1] if xctest else 0) + (testing[-1] if testing else 0)


def _swift(context: Context, subcommand: Sequence[str], *words: str) -> Finished:
    flags = context.environment.get("SWIFTPM_FLAGS", "").split()
    package = f"{context.root}/{context.config.ios.directory}"
    argv = ["swift", *subcommand, *flags, "--package-path", package, *words]
    return context.runner.run(Command(argv, context.root, Stream.CAPTURED))


def _passes_alone(context: Context, test: str) -> bool:
    """A pass is exit 0 with exactly one test executed: `swift test` exits 0 when the filter matches nothing."""
    done = _swift(context, ["test"], "--skip-build", "--filter", exact_pattern(test))
    executed = executed_total(done.output)
    if done.code == 0 and executed == 1:
        return True
    tail = "".join(done.output.splitlines(keepends=True)[-40:])
    print(f"FAILED alone: {test} (exit {done.code}, {executed} test(s) ran)\n{tail}", end="", flush=True)
    return False


def _listing(context: Context) -> Finished:
    built = _swift(context, ["build"], "--build-tests")
    return _swift(context, ["test", "list"], "--skip-build") if built.code == 0 else built


def cases(listing: Finished) -> List[str]:
    """The test cases `swift test list` printed; none when it (or the build) failed."""
    lines = listing.output.splitlines() if listing.code == 0 else []
    return [line for line in lines if "/" in line and " " not in line]


def failure(listing: Finished) -> str:
    return "" if listing.code == 0 else listing.output


def _listed(context: Context) -> List[str]:
    listing = _listing(context)
    print(failure(listing), end="")
    return cases(listing)


def _none() -> int:
    print("swift-shuffled: no tests listed")
    return 1


def _shuffle(context: Context, seed: str) -> int:
    ordered = seeded_order(seed, _listed(context))
    if not ordered:
        return _none()
    print(f"swift-shuffled: seed {seed} -- {len(ordered)} cases, each alone", flush=True)
    failed = list(filterfalse(partial(_passes_alone, context), ordered))
    return report(context, Outcome("swift-shuffled", seed, len(ordered), failed))


def _usage() -> int:
    print("usage: swift-shuffled <seed>")
    return 2


def run(context: Context, arguments: Sequence[str]) -> int:
    return _shuffle(context, arguments[0]) if len(arguments) == 1 else _usage()

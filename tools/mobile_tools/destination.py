"""destination: an `xcodebuild -destination` for an iPhone Simulator this Mac actually has. A model named outright breaks
the day a runner image drops it. In order: [simulators] device on the newest iOS carrying it; the newest iOS's plainest
numbered iPhone ("iPhone 18" over "iPhone 18 Pro Max", and never an unnumbered one such as the dual-screen Duo, which
has an iOS runtime of its own); any iPhone. Given by id, so two runtimes with one model are not ambiguous."""
from __future__ import annotations

import json
import re
from typing import Any, Dict, List, NamedTuple, Optional, Sequence, Tuple, cast

from mobile_tools.context import Context
from mobile_tools.system import Command, Stream

RUNTIME = re.compile(r"SimRuntime\.iOS-(\d+(?:-\d+)*)$")


class Phone(NamedTuple):
    runtime: Tuple[int, ...]
    name: str
    udid: str


def iphones(listing: str) -> List[Phone]:
    """The available iPhones `simctl list devices available -j` says."""
    runtimes = cast(Dict[str, List[Dict[str, Any]]], json.loads(listing or "{}").get("devices", {}))
    versions = {name: found.group(1) for name in runtimes if (found := RUNTIME.search(name))}
    return [Phone(tuple(map(int, version.split("-"))), device["name"], device["udid"])
            for name, version in versions.items() for device in runtimes[name]
            if device.get("isAvailable", True) and device["name"].startswith("iPhone")]


def _plainest_on_the_newest(phones: Sequence[Phone]) -> Optional[Phone]:
    return max(phones, key=lambda phone: (phone.runtime, -len(phone.name), phone.name), default=None)


def chosen(phones: Sequence[Phone], pinned: str) -> Optional[Phone]:
    return (_plainest_on_the_newest([phone for phone in phones if phone.name == pinned])
            or _plainest_on_the_newest([phone for phone in phones if re.match(r"iPhone \d", phone.name)])
            or _plainest_on_the_newest(phones))


def run(context: Context, arguments: Sequence[str]) -> int:
    del arguments
    listed = context.runner.run(Command(["xcrun", "simctl", "list", "devices", "available", "-j"], context.root,
                                        Stream.CAPTURED))
    phone = chosen(iphones(listed.output if listed.code == 0 else ""), context.config.simulators.device)
    print(f"platform=iOS Simulator,id={phone.udid}" if phone else "destination: no iPhone Simulator here")
    return 0 if phone else 1

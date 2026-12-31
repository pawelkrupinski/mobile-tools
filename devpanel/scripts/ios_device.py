"""devicectl: which iPhone or iPad, and waiting until it will take an install and a launch."""
from __future__ import annotations

import json
import os
import re
import tempfile
from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, cast

from host import Context, say

Document = Dict[str, object]


@dataclass(frozen=True)
class Device:
    udid: str
    kind: str
    transport: str
    name: str

    def describe(self) -> str:
        return f"{self.name} ({self.kind}, {self.transport})"


def devicectl_json(ctx: Context, args: Sequence[str]) -> Optional[Document]:
    """`xcrun devicectl <args>`'s --json-output document, or None on failure."""
    fd, path = tempfile.mkstemp(suffix=".json")
    os.close(fd)
    try:
        rc, _ = ctx.host.capture(["xcrun", "devicectl", *args, "--json-output", path, "-q"])
        if rc != 0:
            return None
        with open(path) as handle:
            return cast(Document, json.load(handle))
    except (OSError, ValueError):
        return None
    finally:
        os.unlink(path)


def _object(value: object) -> Document:
    return cast(Document, value) if isinstance(value, dict) else {}


def _text(value: object) -> str:
    return value if isinstance(value, str) else ""


def _listed(doc: Document) -> List[Document]:
    devices = _object(doc.get("result")).get("devices")
    return [_object(d) for d in cast(List[object], devices)] if isinstance(devices, list) else []


def pick_cabled(doc: Document) -> Optional[str]:
    """UDID of the iPhone/iPad to deploy to: the one on a cable (transportType "wired"), else one on Wi-Fi
    ("localNetwork"), else None. Keyed on the live transport, never list order — every phone ever paired
    stays listed, and an unplugged one listed first used to be picked and then waited on forever.
    Simulators are "sameMachine"; the cabled phone may carry no `reality` key, so transport is the only
    reliable filter."""
    for transport in ("wired", "localNetwork"):
        for device in _listed(doc):
            hardware = _object(device.get("hardwareProperties"))
            if (_object(device.get("connectionProperties")).get("transportType") == transport
                    and hardware.get("deviceType") in ("iPhone", "iPad")):
                return _text(hardware.get("udid"))
    return None


def every_device(doc: Document) -> List[Device]:
    """Every paired iOS device, reachable or not; never a simulator (they list as "sameMachine")."""
    found: List[Device] = []
    for device in _listed(doc):
        hardware = _object(device.get("hardwareProperties"))
        transport = _text(_object(device.get("connectionProperties")).get("transportType")) or "?"
        if hardware.get("platform") != "iOS" or not hardware.get("udid") or transport == "sameMachine":
            continue
        name = _text(_object(device.get("deviceProperties")).get("name")) or "?"
        found.append(Device(_text(hardware.get("udid")), _text(hardware.get("deviceType")) or "?", transport, name))
    return found


def unlocked_enough(lock_state: Document) -> bool:
    """devicectl can write to the device: no passcode, or unlocked at least once since boot (data partition
    available). That is the one gate that blocks `devicectl install`; a screen lock after first unlock
    does not."""
    result = _object(lock_state.get("result"))
    return not result.get("passcodeRequired", False) or bool(result.get("unlockedSinceBoot", False))


# Verbatim from a real failed `devicectl device process launch` on a locked iPhone: "…because the device was
# not, or could not be, unlocked", "BSErrorCodeDescription = Locked", "Reason: Locked".
LOCK_ERROR = re.compile(
    r"could not be,? unlocked|was not,? or could not be|BSErrorCodeDescription = Locked"
    r"|reason: locked|device is locked|unlock the device", re.I)


def wait_for_unlock(ctx: Context, udid: str) -> None:
    announced = False
    while True:
        doc = devicectl_json(ctx, ["device", "info", "lockState", "--device", udid])
        if doc is not None and unlocked_enough(doc):
            if announced:
                say("  unlocked.")
            return
        if not announced:
            say("🔒 waiting for iPhone to be unlocked…")
            announced = True
        ctx.host.sleep(2)


def run_unlocked(ctx: Context, cmd: Sequence[str]) -> int:
    """Run a devicectl command, retrying while it fails with the device-locked error. `install` succeeds on a
    screen-locked phone but `launch` doesn't, so this is what makes the app come up the moment you unlock.
    Any other failure returns its exit code at once."""
    announced = False
    while True:
        say(f"\n\033[1m▶ {' '.join(cmd)}\033[0m")
        rc, out = ctx.host.capture(cmd)
        say(out.rstrip("\n"))
        if rc == 0:
            if announced:
                say("  unlocked.")
            return 0
        if not LOCK_ERROR.search(out):
            return rc
        if not announced:
            say("🔒 iPhone is locked — the app will launch as soon as you unlock it…")
            announced = True
        ctx.host.sleep(2)

"""adb: finding it, picking the phone, and waiting until that phone is authorised and unlocked."""
from __future__ import annotations

import os
import re
import shutil
from pathlib import Path
from typing import List, Optional, Tuple

from host import Context, say, warn


def resolve_adb(ctx: Context, android_dir: Path) -> Optional[str]:
    """A usable adb: $DEVPANEL_ADB, adb on PATH, the SDK named by the project's local.properties' sdk.dir,
    then the common SDK locations."""
    override = ctx.env.get("DEVPANEL_ADB")
    if override:
        candidates = [override]
    else:
        on_path = shutil.which("adb", path=ctx.env.get("PATH"))
        if on_path:
            return on_path
        candidates = [f"{sdk}/platform-tools/adb" for sdk in _sdk_dirs(ctx, android_dir) if sdk]
    return next((c for c in candidates if os.path.isfile(c) and os.access(c, os.X_OK)), None)


def _sdk_dirs(ctx: Context, android_dir: Path) -> List[str]:
    props = android_dir / "local.properties"
    named = re.findall(r"^sdk\.dir=(.*)$", props.read_text(), re.M) if props.is_file() else []
    return [*named, ctx.env.get("ANDROID_HOME", ""), ctx.env.get("ANDROID_SDK_ROOT", ""),
            str(Path.home() / "Library/Android/sdk")]


def adb_devices(ctx: Context, adb: str) -> List[Tuple[str, str]]:
    """(serial, state) per attached device, from `adb devices`."""
    out = ctx.host.capture([adb, "devices"])[1]
    return [(f[0], f[1]) for f in (line.split() for line in out.splitlines()[1:]) if len(f) >= 2]


def android_serial(ctx: Context, adb: str) -> Optional[str]:
    """The device to target: $DEVPANEL_ANDROID_SERIAL, else the single ready device, else the first of
    several (with a note on stderr).

    A WiFi phone is listed TWICE — as `host:port` and as its mDNS service name
    (`adb-<serial>-<suffix>._adb-tls-connect._tcp`). One phone, two transports: prefer the addressable
    form so it doesn't look like two devices, and keep the alias only when it is the sole transport."""
    override = ctx.env.get("DEVPANEL_ANDROID_SERIAL")
    if override:
        return override
    ready = [s for s, state in adb_devices(ctx, adb) if state == "device"]
    ready = [s for s in ready if not s.endswith("._tcp")] or ready
    if len(ready) > 1:
        warn(f"  multiple devices attached: {' '.join(ready)} — using the first; "
             "set DEVPANEL_ANDROID_SERIAL to pick")
    return ready[0] if ready else None


def device_state(ctx: Context, adb: str, serial: Optional[str]) -> Optional[str]:
    """adb's state for the device: "device" (ready), "unauthorized" (USB debugging prompt not accepted),
    "offline" (reconnecting), or None when not attached. Without a serial, the first attached device."""
    for found, state in adb_devices(ctx, adb):
        if serial is None or found == serial:
            return state
    return None


def keyguard_showing(dumpsys_window: str) -> bool:
    """Phones expose one flag or the other (an S24 reports only mKeyguardShowing). Neither present means
    "assume unlocked" rather than blocking forever — e.g. a phone set to never lock."""
    for flag in ("mDreamingLockscreen", "mKeyguardShowing"):
        found = re.search(flag + r"=(true|false)", dumpsys_window)
        if found:
            return found.group(1) == "true"
    return False


STATE_HINTS = {
    "unauthorized": "🔒 Android device is unauthorized — accept the “Allow USB debugging” prompt on the device…",
    "offline": "⏳ Android device is offline — reconnecting…",
    "": "🔌 waiting for an Android device to be attached…",
}


def _wait_until_ready(ctx: Context, adb: str, serial: Optional[str]) -> None:
    """`adb wait-for-device` blocks SILENTLY forever on an unauthorized or offline device, so poll the state
    and say what to do."""
    announced: Optional[str] = None
    while True:
        state = device_state(ctx, adb, serial)
        if state == "device":
            if announced is not None:
                say("  device ready.")
            return
        hint = state if state in STATE_HINTS else ""
        if hint != announced:
            say(STATE_HINTS[hint])
            announced = hint
        ctx.host.sleep(2)


def _wait_for_keyguard(ctx: Context, adb: str, serial: Optional[str]) -> None:
    shell = [adb] + (["-s", serial] if serial else []) + ["shell", "dumpsys", "window"]
    announced = False
    while keyguard_showing(ctx.host.capture(shell)[1]):
        if not announced:
            say("🔒 waiting for Android unlock…")
            announced = True
        ctx.host.sleep(2)
    if announced:
        say("  unlocked.")


def wait_for_unlock(ctx: Context, android_dir: Path, serial: Optional[str]) -> None:
    """Block until the (optionally pinned) device is authorized AND its keyguard is dismissed."""
    adb = resolve_adb(ctx, android_dir)
    if adb is None:
        say("  (adb not found — skipping unlock wait; set DEVPANEL_ADB or ANDROID_HOME)")
        return
    _wait_until_ready(ctx, adb, serial)
    # Pin ONE transport: a bare `adb shell` refuses to pick when a WiFi phone is attached twice
    # (host:port + mDNS alias) and prints "more than one device".
    _wait_for_keyguard(ctx, adb, serial or android_serial(ctx, adb))

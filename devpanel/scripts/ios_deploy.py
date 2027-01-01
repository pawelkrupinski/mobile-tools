"""Build for a device, install and launch: on the one cabled phone, or on every paired one."""
from __future__ import annotations

import json
import os
import plistlib
from pathlib import Path
from typing import List, Optional, cast

from actions import Ios
from host import Context, expand, say, step, warn
from ios_device import Device, devicectl_json, every_device, pick_cabled, run_unlocked, wait_for_unlock
from ios_signing import resolve_team


def _cabled(ctx: Context) -> List[Device]:
    udid = pick_cabled(devicectl_json(ctx, ["list", "devices"]) or {})
    if udid is None:
        warn("✗ No cabled iOS device found.\n  Plug in an iPhone/iPad, unlock it, and tap 'Trust'.")
        warn(ctx.host.capture(["xcrun", "devicectl", "list", "devices"])[1])
        return []
    say(f"device: {udid}")
    return [Device(udid, "iOS", "?", udid)]


def _targets(ctx: Context, action: Ios) -> List[Device]:
    override = ctx.env.get(action.device_env) if action.device_env else None
    if override:
        return [Device(override, "iOS", "?", override)]
    if not action.every_device:
        return _cabled(ctx)
    devices = every_device(devicectl_json(ctx, ["list", "devices"]) or {})
    if not devices:
        warn("🔌 No paired iOS device found. Connect/pair an iPhone or iPad, unlock it, trust this Mac, then retry.")
    for device in devices:
        say(f"    · {device.describe()}")
    return devices


def _up_to_date(ctx: Context, action: Ios, app: Path) -> bool:
    """Nothing under the named sources is newer than the built app, so a second device need not wait for a
    no-op rebuild."""
    binary = app / action.scheme
    if not action.skip_build_if_unchanged or not os.access(binary, os.X_OK):
        return False
    built = binary.stat().st_mtime
    for name in action.skip_build_if_unchanged:
        source = ctx.repo_root / name
        files = [source] if source.is_file() else source.rglob("*")
        if any(f.is_file() and f.stat().st_mtime > built for f in files):
            return False
    return True


def _build(ctx: Context, action: Ios, udid: str, team: str, derived: Path) -> int:
    destination = "generic/platform=iOS" if action.generic_destination else f"id={udid}"
    values = {"team": team, "repo": str(ctx.repo_root)}
    return step(ctx, ["xcodebuild", "-project", str(ctx.repo_root / action.project), "-scheme", action.scheme,
                      "-configuration", action.configuration, "-destination", destination,
                      "-derivedDataPath", str(derived),
                      *[expand(word, values) for word in action.build_args], "build"])


def _bundle_id(ctx: Context, app: Path) -> str:
    """Read from the fresh build, so a team-namespace change doesn't break the launch step."""
    return cast(str, plistlib.loads(ctx.host.read_bytes(app / "Info.plist"))["CFBundleIdentifier"])


def _launch(action: Ios, udid: str, bundle_id: str, lan_ip: str) -> List[str]:
    options = ["--terminate-existing"] if action.restart else []
    if action.launch_env:
        env = {name: expand(value, {"lan_ip": lan_ip}) for name, value in action.launch_env.items()}
        options += ["--environment-variables", json.dumps(env)]
    return ["xcrun", "devicectl", "device", "process", "launch", "--device", udid, *options, bundle_id]


def _install(udid: str, app: Path) -> List[str]:
    return ["xcrun", "devicectl", "device", "install", "app", "--device", udid, str(app)]


def _waiting_fan_out(ctx: Context, action: Ios, devices: List[Device], app: Path, lan_ip: str) -> int:
    """Each device in turn, waiting out a locked screen; the first other failure stops."""
    bundle_id = action.bundle_id or _bundle_id(ctx, app)
    for device in devices:
        for cmd in (_install(device.udid, app), _launch(action, device.udid, bundle_id, lan_ip)):
            rc = run_unlocked(ctx, cmd)
            if rc != 0:
                return rc
    return 0


def _best_effort_fan_out(ctx: Context, action: Ios, devices: List[Device], app: Path, lan_ip: str) -> int:
    """Every device is tried: one locked or unreachable one can't fail the rest."""
    bundle_id = action.bundle_id or _bundle_id(ctx, app)
    failed: List[str] = []
    for device in devices:
        say(f"\n\033[1m▶ deploy → {device.describe()}\033[0m")
        if step(ctx, _install(device.udid, app)) != 0:
            say("  ✗ install failed (device locked, not registered, or Developer Mode off).")
            failed.append(device.name)
        elif step(ctx, _launch(action, device.udid, bundle_id, lan_ip)) != 0:
            say(f"  ⚠️ installed, but launch was declined — unlock the device and open {action.scheme}.")
    installed = len(devices) - len(failed)
    say(f"\n▶ done: installed on {installed} device(s).")
    if failed:
        say(f"  not installed on: {', '.join(failed)}")
        say("  → unlock the device + enable Developer Mode (Settings ▸ Privacy & Security ▸ Developer Mode), "
            "or register it once via Xcode, then retry.")
    return 0 if installed else 1


def _built_app(action: Ios, derived: Path) -> Optional[Path]:
    products = derived / f"Build/Products/{action.configuration}-iphoneos"
    named = products / f"{action.scheme}.app"
    apps = [named] if named.is_dir() else sorted(products.glob("*.app"))
    if not apps:
        warn(f"✗ build produced no .app under {products}")
        return None
    return apps[0]


def _ensure_built(ctx: Context, action: Ios, udid: str, team: str) -> "tuple[int, Optional[Path]]":
    derived = ctx.repo_root / action.derived_data
    expected = derived / f"Build/Products/{action.configuration}-iphoneos/{action.scheme}.app"
    if _up_to_date(ctx, action, expected):
        say("▶ app is up to date — skipping the build.")
        return 0, expected
    rc = _build(ctx, action, udid, team, derived)
    if rc != 0:
        return rc, None
    app = _built_app(action, derived)
    return (1, None) if app is None else (0, app)


def _settings(ctx: Context, action: Ios, local_config: str) -> "Optional[tuple[str, str]]":
    """The signing team and the LAN address this action needs, before any device is touched; None, explained,
    when one is missing."""
    team = resolve_team(ctx, action.team, local_config) if action.team else ""
    if action.team and not team:
        return None
    lan_ip = ctx.host.lan_ip() if action.launch_env else ""
    if action.launch_env and not lan_ip:
        warn("✗ this Mac has no LAN address, so the phone cannot reach it — connect both to one network.")
        return None
    return team, lan_ip


def deploy(ctx: Context, action: Ios, local_config: str) -> int:
    """Automatic signing may provision, and register a phone new to the team, as the config's build_args say."""
    settings = _settings(ctx, action, local_config)
    devices = [] if settings is None else _targets(ctx, action)
    if settings is None or not devices:
        return 1
    team, lan_ip = settings
    if action.wait_when_locked:
        for device in devices:
            wait_for_unlock(ctx, device.udid)
    rc, app = _ensure_built(ctx, action, devices[0].udid, team)
    if app is None:
        return rc
    fan_out = _waiting_fan_out if action.wait_when_locked else _best_effort_fan_out
    return fan_out(ctx, action, devices, app, lan_ip)

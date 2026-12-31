"""Build, then install and launch on the attached Android phone (USB or WiFi)."""
from __future__ import annotations

from pathlib import Path
from typing import List, Optional

from actions import Android, Install
from android import android_serial, resolve_adb, wait_for_unlock
from host import Context, announce, expand, say, step, warn


def _reverse_port(ctx: Context, install: Install) -> Optional[int]:
    """The port the phone's loopback must reach on this Mac, if any."""
    local = install.reverse_if_local
    if local is None:
        return install.reverse_port
    url = ctx.env.get(local.url_env, "")
    if "localhost" not in url and "127.0.0.1" not in url:
        return install.reverse_port
    return int(ctx.env.get(local.port_env) or local.port)


def _install_apk(ctx: Context, adb: List[str], install: Install, workdir: Path) -> int:
    """Install over what is there; a differently-signed build cannot be updated in place, so remove it
    (which clears its data) and install again."""
    cmd = [*adb, "install", "-r", "-d", install.apk]
    say(f"\n\033[1m▶ {' '.join(cmd)}\033[0m")
    rc, out = ctx.host.capture(cmd, workdir)
    say(out.rstrip("\n"))
    if rc == 0 or "INSTALL_FAILED_UPDATE_INCOMPATIBLE" not in out:
        return rc
    say(f"↻ signature mismatch — uninstalling {install.app_id} and reinstalling (clears app data)…")
    step(ctx, [*adb, "uninstall", install.app_id], workdir)
    return step(ctx, cmd, workdir)


def _launch_command(adb: List[str], install: Install) -> List[str]:
    extras = [word for name, value in install.launch_extras.items() for word in ("--es", name, value)]
    restart = ["-S"] if install.restart else []
    return [*adb, "shell", "am", "start", *restart, "-n", install.component, *extras]


def _build_install_launch(ctx: Context, install: Install, build: List[str], workdir: Path,
                          serial: Optional[str]) -> int:
    rc = step(ctx, build, workdir)
    if rc != 0:
        return rc
    adb = [resolve_adb(ctx, workdir) or "adb"] + (["-s", serial] if serial else [])
    port = _reverse_port(ctx, install)
    if port is not None:
        rc = step(ctx, [*adb, "reverse", f"tcp:{port}", f"tcp:{port}"], workdir)
        if rc != 0:
            warn(f"✗ adb could not reverse :{port}")
            return rc
    rc = _install_apk(ctx, adb, install, workdir)
    return rc if rc != 0 else step(ctx, _launch_command(adb, install), workdir)


def deploy(ctx: Context, action: Android, label: str) -> int:
    """Waits for the device FIRST, then picks the serial: resolving before the wait reads adb while the
    phone may not be attached yet."""
    workdir = ctx.repo_root / action.directory
    serial = ctx.env.get("DEVPANEL_ANDROID_SERIAL") or None
    wait_for_unlock(ctx, workdir, serial)
    adb = resolve_adb(ctx, workdir)
    serial = android_serial(ctx, adb) if adb else serial
    values = {"repo": str(ctx.repo_root), "home": str(Path.home()), "serial": serial or ""}
    build = [expand(word, values) for word in action.command]
    if serial and action.serial_arg:
        build.append(expand(action.serial_arg, values))
    if action.install is not None:
        return _build_install_launch(ctx, action.install, build, workdir, serial)
    announce(label, workdir, build)
    ctx.host.exec(workdir, build)
    return 0

#!/usr/bin/env python3
"""DevPanel actions: one entry point per panel button.

    devpanel.py <config.json> <button> [<variant>]

Stdlib only, and 3.9-compatible: the panel runs it with the system /usr/bin/python3. Every side effect goes
through `Host` (machine.py), so the tests drive the real logic against scripted device replies instead of real phones.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Dict, Mapping, Optional, Sequence

import android_deploy
import ios_deploy
from actions import Android, Command, Environment, FreePorts, Ios, Preconditions
from config import Button, Config, ConfigError, load
from host import Context, Host, announce, expand, say, warn, with_dev_tool_path
from processes import free_port, listeners


def repo_root(env: Mapping[str, str], config_dir: Path, config: Config) -> Path:
    """A worktree the panel passes via DEVPANEL_REPO_ROOT (the long-press "run on worktree" menu), else the
    checkout the config names, relative to its own folder."""
    override = env.get("DEVPANEL_REPO_ROOT")
    return Path(override) if override else Path(os.path.normpath(config_dir / config.repo_root))


def _java_home(ctx: Context, version: str) -> Dict[str, str]:
    rc, out = ctx.host.capture(["/usr/libexec/java_home", "-v", version])
    if rc != 0:
        warn(f"  (no JDK {version} found by java_home; keeping the current JAVA_HOME)")
        return {}
    return {"JAVA_HOME": out.strip()}


def _apply(ctx: Context, config: Config, environment: Environment) -> None:
    """Defaults fill only what the caller left unset; `env` and `java` override."""
    values = {"home": str(Path.home()), "repo": str(ctx.repo_root)}
    defaults = {**config.env_defaults, **environment.defaults}
    updates = {k: expand(v, values) for k, v in defaults.items() if not ctx.env.get(k)}
    updates.update({k: expand(v, values) for k, v in environment.forced.items()})
    if environment.java:
        updates.update(_java_home(ctx, environment.java))
    if updates:
        ctx.env = {**ctx.env, **updates}
        ctx.host.export(updates)


def _command(ctx: Context, action: Command, label: str) -> int:
    for port in action.free_ports:
        free_port(ctx, port)
    workdir = ctx.repo_root / action.directory
    values = {"repo": str(ctx.repo_root), "home": str(Path.home()), "config_dir": str(ctx.config_dir)}
    cmd = [expand(word, values) for word in action.command]
    announce(label, workdir, cmd)
    if action.lan_relay is not None:
        lan_ip = ctx.host.lan_ip()
        if lan_ip:
            return ctx.host.run_with_relay(workdir, cmd, lan_ip, action.lan_relay)
        warn("  (no LAN address: only this Mac and cabled Android phones can reach the server)")
    ctx.host.exec(workdir, cmd)
    return 0


def _source_has(path: Path, text: str) -> bool:
    files = [path] if path.is_file() else path.rglob("*")
    return any(f.is_file() and text in f.read_text(errors="ignore") for f in files)


def _unmet(ctx: Context, requires: Preconditions) -> str:
    """Why a device action cannot start, or ""."""
    source = requires.source
    if source and not _source_has(ctx.repo_root / source.path, source.text):
        return f"the app does not read {source.text} yet (nothing under {source.path} names it)."
    if requires.port is not None and not listeners(ctx, requires.port):
        return f"nothing is listening on :{requires.port} — start the mock server first."
    return ""


def _run(ctx: Context, config: Config, button: Button, variant: str) -> int:
    action = button.action if not variant else next(v.action for v in button.variants if v.id == variant)
    if isinstance(action, FreePorts):
        for port in action.ports:
            say(f"▶ free :{port}")
            free_port(ctx, port)
        return 0
    _apply(ctx, config, action.env)
    if isinstance(action, Command):
        return _command(ctx, action, button.title)
    unmet = _unmet(ctx, action.requires)
    if unmet:
        warn(f"✗ {unmet}")
        return 1
    if isinstance(action, Android):
        return android_deploy.deploy(ctx, action, button.title)
    assert isinstance(action, Ios)
    return ios_deploy.deploy(ctx, action, config.local_config)


def run_button(ctx: Context, config: Config, button_id: str, variant: str = "") -> int:
    button: Optional[Button] = next((b for b in config.buttons if b.id == button_id), None)
    if button is None or (variant and variant not in [v.id for v in button.variants]):
        warn(f"usage: devpanel.py <config> {{{','.join(b.id for b in config.buttons)}}} [<variant>]")
        return 2
    return _run(ctx, config, button, variant)


def main(argv: Sequence[str]) -> int:
    if len(argv) not in (2, 3):
        warn("usage: devpanel.py <config.json> <button> [<variant>]")
        return 2
    path = Path(argv[0]).resolve()
    try:
        config = load(path)
    except ConfigError as error:
        warn(f"✗ {error}")
        return 2
    host = Host()
    host.export(with_dev_tool_path(host.environment()))
    env = host.environment()
    ctx = Context(host=host, env=env, repo_root=repo_root(env, path.parent, config), config_dir=path.parent)
    return run_button(ctx, config, argv[1], argv[2] if len(argv) == 3 else "")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

"""What every action is handed (`Context`, its `Host` the seam to the machine) and the helpers they share."""
from __future__ import annotations

import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Mapping, Optional, Sequence

from machine import Host


@dataclass
class Context:
    host: Host
    env: Mapping[str, str]
    repo_root: Path
    config_dir: Path


def say(text: str = "") -> None:
    print(text, flush=True)


def warn(text: str) -> None:
    print(text, file=sys.stderr, flush=True)


def step(ctx: Context, cmd: Sequence[str], cwd: Optional[Path] = None) -> int:
    """Announce and run one command of a multi-step action."""
    say(f"\n\033[1m▶ {' '.join(cmd)}\033[0m")
    return ctx.host.run(cmd, cwd)


def announce(label: str, workdir: Path, cmd: Sequence[str]) -> None:
    say(f"\033[1m▶ {label}\033[0m")
    say(f"  dir: {workdir}\n  cmd: {' '.join(cmd)}\n")


def with_dev_tool_path(env: Mapping[str, str]) -> Dict[str, str]:
    """A GUI-launched .app inherits a minimal PATH (no Homebrew, no Android SDK), so sbt / adb / gradle
    aren't found the way they are in a terminal. Append the usual dev-tool locations that exist and
    aren't already on PATH."""
    home = Path.home()
    extra = ["/opt/homebrew/bin", "/usr/local/bin", str(home / "Library/Android/sdk/platform-tools"),
             str(home / ".local/bin")]
    extra += [f"{env[k]}/platform-tools" for k in ("ANDROID_HOME", "ANDROID_SDK_ROOT") if env.get(k)]
    parts = env.get("PATH", "").split(":")
    parts += [p for p in extra if Path(p).is_dir() and p not in parts]
    return {**env, "PATH": ":".join(p for p in parts if p)}


def expand(text: str, values: Mapping[str, str]) -> str:
    """Fill the config placeholders ({repo}, {home}, …); any other brace stays as written."""
    for name, value in values.items():
        text = text.replace("{" + name + "}", value)
    return text

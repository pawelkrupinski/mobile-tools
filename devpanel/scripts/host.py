"""The seam between the actions and the machine: every command, sleep and environment change goes through `Host`."""
from __future__ import annotations

import os
import socket
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Mapping, Optional, Sequence, Tuple

import relay


class Host:
    """The real machine: the only place commands are actually run."""

    def run(self, cmd: Sequence[str], cwd: Optional[Path] = None) -> int:
        """Run with output streamed straight to our stdout; return the exit code."""
        sys.stdout.flush()
        return subprocess.call(list(cmd), cwd=cwd)

    def capture(self, cmd: Sequence[str], cwd: Optional[Path] = None, stdin: str = "") -> Tuple[int, str]:
        """Run with stdout+stderr merged and captured; (127, "") if not found."""
        try:
            done = subprocess.run(list(cmd), cwd=cwd, input=stdin.encode(), stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT)
        except OSError:
            return 127, ""
        return done.returncode, done.stdout.decode("utf-8", "replace")

    def exec(self, cwd: Path, cmd: Sequence[str]) -> None:
        """Replace this process, so a long-running sbt/gradle owns the console."""
        sys.stdout.flush()
        os.chdir(cwd)
        os.execvp(cmd[0], list(cmd))

    def run_with_relay(self, cwd: Path, cmd: Sequence[str], lan_ip: str, port: int) -> int:
        """Run a server that listens on loopback while passing connections to `lan_ip` on to it."""
        sys.stdout.flush()
        return relay.run(cwd, cmd, lan_ip, port, port)

    def export(self, values: Mapping[str, str]) -> None:
        os.environ.update(values)

    def lan_ip(self) -> str:
        """This Mac's address on the local network, "" when it has none. Sends no packet."""
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            try:
                probe.connect(("10.255.255.255", 1))
            except OSError:
                return ""
            address = str(probe.getsockname()[0])
        return "" if address.startswith("127.") else address

    def sleep(self, seconds: float) -> None:
        time.sleep(seconds)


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

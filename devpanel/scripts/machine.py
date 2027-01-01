"""The real machine behind the actions' seam: the only place commands are run and files, processes and the environment
are touched. The tests' ScriptedHost replaces what would reach a device."""
from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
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

    def environment(self) -> Dict[str, str]:
        return dict(os.environ)

    def which(self, name: str, path: Optional[str]) -> Optional[str]:
        return shutil.which(name, path=path)

    def is_executable(self, path: str) -> bool:
        return os.path.isfile(path) and os.access(path, os.X_OK)

    def text_if_file(self, path: Path) -> str:
        """The file's text, "" when there is no such file."""
        return path.read_text() if path.is_file() else ""

    def read_bytes(self, path: Path) -> bytes:
        with open(path, "rb") as handle:
            return handle.read()

    def write_bytes(self, path: str, data: bytes) -> None:
        with open(path, "wb") as handle:
            handle.write(data)

    def signal_process(self, pid: int, number: int) -> None:
        try:
            os.kill(pid, number)
        except (ProcessLookupError, PermissionError):
            pass  # already gone, or not ours to stop

    def capture_json_output(self, cmd: Sequence[str]) -> Optional[str]:
        """What `cmd --json-output <file> -q` (devicectl) writes to the file; None when the command fails."""
        fd, path = tempfile.mkstemp(suffix=".json")
        os.close(fd)
        try:
            rc, _ = self.capture([*cmd, "--json-output", path, "-q"])
            if rc != 0:
                return None
            with open(path) as handle:
                return handle.read()
        except (OSError, ValueError):
            return None
        finally:
            os.unlink(path)

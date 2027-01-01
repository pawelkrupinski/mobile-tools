"""system.py's effects on the real machine: child processes, the file system, and the inherited environment."""
from __future__ import annotations

import fnmatch
import os
import shutil
import subprocess
import tempfile
from typing import Dict, List, Optional

from mobile_tools.system import TIMED_OUT, Child, Command, Finished, Stream


class SystemRunner:
    def run(self, command: Command) -> Finished:
        environment = {**os.environ, **command.environment}
        captured = command.stream is not Stream.LIVE
        try:
            done = subprocess.run(list(command.argv), cwd=command.directory, env=environment, check=False,
                                  input=command.input, stdout=subprocess.PIPE if captured else None,
                                  stderr=subprocess.STDOUT if command.stream is Stream.CAPTURED else None,
                                  timeout=command.timeout)
        except FileNotFoundError as missing:
            return Finished(127, f"{missing.filename}: not found\n")
        except subprocess.TimeoutExpired:
            return Finished(TIMED_OUT, f"{command.argv[0]}: no answer in {command.timeout} s\n")
        return Finished(done.returncode, done.stdout.decode(errors="replace") if captured else "")

    def start(self, command: Command) -> Child:
        environment = {**os.environ, **command.environment}
        return SystemChild(subprocess.Popen(list(command.argv), cwd=command.directory, env=environment))


class SystemChild:
    def __init__(self, process: "subprocess.Popen[bytes]") -> None:
        self.process = process
        self.pid = process.pid

    def wait_up_to(self, seconds: float) -> Optional[int]:
        try:
            return self.process.wait(seconds)
        except subprocess.TimeoutExpired:
            return None

    def send_signal(self, number: int) -> None:
        self.process.send_signal(number)


class SystemFiles:
    def read_bytes(self, path: str) -> bytes:
        with open(path, "rb") as handle:
            return handle.read()

    def write_text(self, path: str, text: str) -> None:
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        with tempfile.NamedTemporaryFile("w", dir=os.path.dirname(path) or ".", delete=False) as handle:
            handle.write(text)
        os.replace(handle.name, path)

    def is_file(self, path: str) -> bool:
        return os.path.isfile(path)

    def is_directory(self, path: str) -> bool:
        return os.path.isdir(path)

    def under(self, directory: str) -> List[str]:
        return sorted(os.path.join(parent, name) for parent, _, names in os.walk(directory) for name in names)

    def matching(self, root: str, pattern: str) -> List[str]:
        return [path for path in self.under(root) if fnmatch.fnmatch(os.path.relpath(path, root), pattern)]

    def remove(self, path: str) -> None:
        if os.path.exists(path):
            os.remove(path)

    def remove_tree(self, path: str) -> None:
        shutil.rmtree(path, ignore_errors=True)

    def copy_tree(self, source: str, target: str) -> None:
        shutil.copytree(source, target, dirs_exist_ok=True)

    def private_directory(self) -> str:
        return tempfile.mkdtemp(prefix="mobile-tools-")


def current_directory() -> str:
    return os.getcwd()


def environment() -> Dict[str, str]:
    return dict(os.environ)


def checkout_root(start: str, marker: str) -> str:
    """The nearest directory at or above `start` holding the file `marker`; `start` itself when none does."""
    directory = start
    while not os.path.isfile(os.path.join(directory, marker)):
        parent = os.path.dirname(directory)
        if parent == directory:
            return start
        directory = parent
    return directory

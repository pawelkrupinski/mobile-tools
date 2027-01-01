"""system.py's effects on the real machine: child processes, the file system, and the inherited environment."""
from __future__ import annotations

import fcntl
import fnmatch
import os
import shutil
import signal
import socket
import subprocess
import tempfile
import time
from types import FrameType
from typing import Dict, List, Optional

from mobile_tools.system import TIMED_OUT, Child, Command, Finished, Group, Held, Stream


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
        own = command.group is Group.OWN
        if not command.log:
            return SystemChild(subprocess.Popen(list(command.argv), cwd=command.directory, env=environment,
                                                start_new_session=own), command.group)
        os.makedirs(os.path.dirname(command.log) or ".", exist_ok=True)
        with open(command.log, "wb") as log:
            return SystemChild(subprocess.Popen(list(command.argv), cwd=command.directory, env=environment, stdout=log,
                                                stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                                start_new_session=own), command.group)


class SystemChild:
    def __init__(self, process: "subprocess.Popen[bytes]", group: Group = Group.SHARED) -> None:
        self.process = process
        self.group = group
        self.pid = process.pid

    def wait_up_to(self, seconds: float) -> Optional[int]:
        try:
            return self.process.wait(seconds)
        except subprocess.TimeoutExpired:
            return None

    def send_signal(self, number: int) -> None:
        if self.group is not Group.OWN:
            self.process.send_signal(number)
            return
        try:
            os.killpg(self.pid, number)  # the leader may be gone with its children still running
        except (ProcessLookupError, PermissionError):  # macOS says "not permitted" of a group of zombies
            pass


class SystemLock:
    def __init__(self, descriptor: int) -> None:
        self.descriptor = descriptor

    def release(self) -> None:
        os.close(self.descriptor)


class SystemHost:
    def __init__(self) -> None:
        self.signals: List[int] = []

    def now(self) -> float:
        return time.time()

    def monotonic(self) -> float:
        return time.monotonic()

    def sleep(self, seconds: float) -> None:
        time.sleep(seconds)

    def pid(self) -> int:
        return os.getpid()

    def port_is_free(self, port: int) -> bool:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                return False
        return True

    def try_lock(self, path: str) -> Optional[Held]:
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        descriptor = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)  # not inherited by children
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            os.close(descriptor)
            return None
        return SystemLock(descriptor)

    def watch_signals(self) -> None:
        def note(number: int, _frame: Optional[FrameType]) -> None:
            self.signals.append(number)

        for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(number, note)

    def interrupted(self) -> Optional[int]:
        return self.signals[0] if self.signals else None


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

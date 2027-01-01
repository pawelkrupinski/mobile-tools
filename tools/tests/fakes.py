"""In-memory twins of mobile_tools.live (held to one contract by system_test.py)."""
from __future__ import annotations

import fnmatch
import posixpath
from typing import Dict, List, Mapping, Optional, Set

from mobile_tools.config import parse
from mobile_tools.context import Context
from mobile_tools.system import Command, Finished, Held


class FakeFiles:
    def __init__(self, contents: Optional[Mapping[str, str]] = None) -> None:
        self.contents: Dict[str, bytes] = {path: text.encode() for path, text in (contents or {}).items()}

    def read_bytes(self, path: str) -> bytes:
        return self.contents[path]

    def write_text(self, path: str, text: str) -> None:
        self.contents[path] = text.encode()

    def is_file(self, path: str) -> bool:
        return path in self.contents

    def is_directory(self, path: str) -> bool:
        return any(name.startswith(path + "/") for name in self.contents)

    def under(self, directory: str) -> List[str]:
        return sorted(path for path in self.contents if path.startswith(directory + "/"))

    def matching(self, root: str, pattern: str) -> List[str]:
        return [path for path in self.under(root) if fnmatch.fnmatch(posixpath.relpath(path, root), pattern)]

    def remove(self, path: str) -> None:
        self.contents.pop(path, None)

    def remove_tree(self, path: str) -> None:
        for name in self.under(path):
            del self.contents[name]

    def copy_tree(self, source: str, target: str) -> None:
        for name in self.under(source):
            self.contents[target + name[len(source):]] = self.contents[name]

    def private_directory(self) -> str:
        return "/private/mobile-tools-1"


class FakeChild:
    pid = 100

    def __init__(self, code: int, running_for: int = 0) -> None:
        self.code = code
        self.running_for = running_for  # polls answered "still running"

    def wait_up_to(self, seconds: float) -> Optional[int]:
        del seconds
        self.running_for -= 1
        return None if self.running_for >= 0 else self.code

    def send_signal(self, number: int) -> None:
        del number


class FakeLock:
    def __init__(self, locked: Set[str], path: str) -> None:
        self.locked, self.path = locked, path

    def release(self) -> None:
        self.locked.discard(self.path)


class FakeHost:
    """Time passes only by sleeping. `lock_free_at` is when another process's hold of every lock ends."""

    def __init__(self, lock_free_at: float = 0.0) -> None:
        self.elapsed = 0.0
        self.lock_free_at = lock_free_at
        self.locked: Set[str] = set()
        self.busy_ports: Set[int] = set()
        self.signal_at: Optional[float] = None  # a SIGINT arrives then

    def now(self) -> float:
        return 1_800_000_000.0 + self.elapsed

    def monotonic(self) -> float:
        return self.elapsed

    def sleep(self, seconds: float) -> None:
        self.elapsed += seconds

    def pid(self) -> int:
        return 42

    def port_is_free(self, port: int) -> bool:
        return port not in self.busy_ports

    def try_lock(self, path: str) -> Optional[Held]:
        if path in self.locked or self.elapsed < self.lock_free_at:
            return None
        self.locked.add(path)
        return FakeLock(self.locked, path)

    def watch_signals(self) -> None:
        pass

    def interrupted(self) -> Optional[int]:
        return 2 if self.signal_at is not None and self.elapsed >= self.signal_at else None


class FakeRunner:
    """Answers a command by the first `answers` key found in its joined words (default: exit 0, no output)."""

    def __init__(self, answers: Optional[Mapping[str, Finished]] = None) -> None:
        self.answers = dict(answers or {})
        self.commands: List[Command] = []

    def run(self, command: Command) -> Finished:
        self.commands.append(command)
        words = " ".join(command.argv)
        return next((answer for key, answer in self.answers.items() if key in words), Finished(0))

    def start(self, command: Command) -> "FakeChild":
        return FakeChild(self.run(command).code)

    def said(self) -> List[str]:
        return [" ".join(command.argv) for command in self.commands]


def context(toml: str = "", files: Optional[FakeFiles] = None, runner: Optional[FakeRunner] = None,
            environment: Optional[Mapping[str, str]] = None) -> Context:
    return Context(parse(toml), files or FakeFiles(), runner or FakeRunner(), dict(environment or {}), "/repo", "/repo/here")

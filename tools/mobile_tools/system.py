"""THE EFFECTS: processes and files, each behind a Protocol. Every other module takes them as parameters: live.py is the
real implementation, and the tests use the in-memory twins of tests/fakes.py, held to the same contract."""
from __future__ import annotations

import enum
from dataclasses import dataclass, field
from typing import List, Mapping, Optional, Protocol, Sequence


TIMED_OUT = 124  # as timeout(1)


class Stream(enum.Enum):
    LIVE = "live"          # the child writes to this process's terminal; Finished.output is empty
    CAPTURED = "captured"  # stdout and stderr together, in Finished.output
    ANSWER = "answer"      # stdout alone in Finished.output, for a program to read; stderr to this process's


class Group(enum.Enum):
    SHARED = "shared"  # this process's group: Ctrl-C at the terminal reaches the child too
    OWN = "own"        # its own: a signal sent to it reaches every process it started


def exit_status(status: int) -> int:
    """A signalled child's negative status as the shell's 128 + signal."""
    return status if status >= 0 else 128 - status


@dataclass(frozen=True)
class Command:
    argv: Sequence[str]
    directory: str
    stream: Stream = Stream.LIVE
    environment: Mapping[str, str] = field(default_factory=dict[str, str])  # added to the inherited one
    input: bytes = b""
    timeout: Optional[float] = None  # seconds; past it the child is killed and Finished.code is TIMED_OUT
    log: str = ""  # `start` only: the child's stdout and stderr go to this file, made anew
    group: Group = Group.SHARED  # `start` only


class Child(Protocol):
    pid: int

    def wait_up_to(self, seconds: float) -> Optional[int]: ...  # None: still running
    def send_signal(self, number: int) -> None: ...


@dataclass(frozen=True)
class Finished:
    code: int
    output: str = ""


class Runner(Protocol):
    def run(self, command: Command) -> Finished: ...
    def start(self, command: Command) -> Child: ...


class Held(Protocol):
    def release(self) -> None: ...


class Host(Protocol):
    """The machine as a long-running command sees it: the clocks, signals, ports and a lock held by one process."""

    def now(self) -> float: ...        # seconds since 1970
    def monotonic(self) -> float: ...  # seconds, for deadlines
    def sleep(self, seconds: float) -> None: ...
    def pid(self) -> int: ...
    def port_is_free(self, port: int) -> bool: ...
    def try_lock(self, path: str) -> Optional[Held]: ...  # None: held; a holder that dies lets go
    def watch_signals(self) -> None: ...  # from now on SIGINT, SIGTERM and SIGHUP are noted, not fatal
    def interrupted(self) -> Optional[int]: ...  # the first signal noted


class Files(Protocol):
    def read_bytes(self, path: str) -> bytes: ...
    def write_text(self, path: str, text: str) -> None: ...
    def is_file(self, path: str) -> bool: ...
    def is_directory(self, path: str) -> bool: ...
    def under(self, directory: str) -> List[str]: ...
    def matching(self, root: str, pattern: str) -> List[str]: ...
    def remove(self, path: str) -> None: ...
    def remove_tree(self, path: str) -> None: ...
    def copy_tree(self, source: str, target: str) -> None: ...
    def private_directory(self) -> str: ...  # new, empty, outside every checkout, its owner's alone


def text_of(files: Files, path: str) -> str:
    """The file's text, "" when there is no such file."""
    return files.read_bytes(path).decode(errors="replace") if files.is_file(path) else ""

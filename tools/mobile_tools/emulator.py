"""emulator prepare | run [--reverse PORT]... [--timeout S] [--wait S] -- <command...>: UI tests on a headless Android
emulator started from a saved state instead of booted.

`prepare` makes the product's AVD ([emulator] in mobile-tools.toml) from an installed system image, boots it until calm
and saves the state. `run` starts from that state on a free port, gives the command ANDROID_SERIAL and adb, and stops the
emulator however the command ends; it prepares first when there is no saved state or it no longer fits. One emulator of
this tool at a time per machine. Nothing is downloaded, and an AVD this tool did not make is never touched.

Exit: the command's own; 2 the tool could not (said why); 3 not configured; 124 past --timeout; 128+n signal n."""
from __future__ import annotations

import argparse
import contextlib
import enum
import os
import signal
from dataclasses import dataclass, replace
from typing import Generator, List, Optional, Sequence

from mobile_tools import avd
from mobile_tools.context import NOT_CONFIGURED, Context
from mobile_tools.devtest import sdk_directory
from mobile_tools.system import TIMED_OUT, Child, Command, Group, Host, Stream, exit_status, text_of

ADB_SECONDS = 30.0
BOOT_SECONDS = 600.0   # a first boot on a busy machine
LOAD_SECONDS = 120.0   # measured: 4 s
CALM_SECONDS = 600.0   # measured: 147 s from the start of a boot
CLOCK_SECONDS = 30.0
SAVE_SECONDS = 180.0
STOP_SECONDS = 30.0
WAIT_SECONDS = 1800.0
TIMEOUT_SECONDS = 3600.0
SCALES = ("window_animation_scale", "transition_animation_scale", "animator_duration_scale")


class Failed(Exception):
    """The run ends here with `code`; the words say why."""

    def __init__(self, why: str, code: int = 2) -> None:
        super().__init__(why)
        self.code = code


class Stale(Exception):
    """The saved state did not load."""


@dataclass(frozen=True)
class Session:
    context: Context
    host: Host
    sdk: str

    def _home(self) -> str:
        return self.context.environment.get("HOME", "/")

    @property
    def state(self) -> str:
        return os.path.join(self._home(), ".cache/mobile-tools")

    @property
    def directory(self) -> str:
        environment = self.context.environment
        user = environment.get("ANDROID_USER_HOME") or os.path.join(self._home(), ".android")
        avds = environment.get("ANDROID_AVD_HOME") or os.path.join(user, "avd")
        return os.path.join(avds, f"{self.context.config.emulator.avd}.avd")

    @property
    def pointer(self) -> str:
        return self.directory[:-len(".avd")] + ".ini"

    @property
    def adb(self) -> str:
        return f"{self.sdk}/platform-tools/adb"

    @property
    def emulator(self) -> str:
        return f"{self.sdk}/emulator/emulator"

    @property
    def log(self) -> str:
        return os.path.join(self.state, "emulator.log")

    @property
    def record(self) -> str:
        return os.path.join(self.state, "emulator.holder")


def say(words: str) -> None:
    print(f"emulator: {words}", flush=True)


def _check_signals(session: Session) -> None:
    number = session.host.interrupted()
    if number is not None:
        raise Failed(f"stopped by signal {number}", 128 + number)


def _pause(session: Session, seconds: float) -> None:
    session.host.sleep(seconds)
    _check_signals(session)


def _answer(session: Session, *argv: str, timeout: float = ADB_SECONDS) -> str:
    # both streams: a failure answers "" whatever it said, and adb's "device offline" during a boot is not ours to print
    done = session.context.runner.run(Command(argv, session.context.root, Stream.CAPTURED, timeout=timeout))
    return done.output.strip() if done.code == 0 else ""


def _adb(session: Session, port: int, *words: str, timeout: float = ADB_SECONDS) -> str:
    return _answer(session, session.adb, "-s", avd.serial(port), *words, timeout=timeout)


def _wanted_stamp(session: Session) -> str:
    wanted, files = session.context.config.emulator, session.context.files
    image = f"{session.sdk}/{avd.image_of(wanted.system_image).relative}"
    return avd.stamp(wanted, avd.revision(text_of(files, f"{session.sdk}/emulator/source.properties")),
                     avd.revision(text_of(files, f"{image}/source.properties")))


def _require(session: Session) -> None:
    """Everything that would have to be downloaded, named."""
    name = session.context.config.emulator.system_image
    needed = [(session.adb, "platform-tools"), (session.emulator, "emulator"),
              (f"{session.sdk}/{avd.image_of(name).relative}/source.properties", name)]
    missing = [package for path, package in needed if not session.context.files.is_file(path)]
    if missing:
        listed = " ".join(f'"{package}"' for package in missing)
        raise Failed(f"missing under {session.sdk}: {', '.join(missing)} -- install with: sdkmanager {listed}")


def _found(session: Session) -> avd.Found:
    files, directory = session.context.files, session.directory
    return avd.Found(files.is_directory(directory) or files.is_file(session.pointer),
                     text_of(files, f"{directory}/mobile-tools.txt"),
                     files.is_file(f"{directory}/snapshots/{avd.SNAPSHOT}/snapshot.pb"))


def _free_port(session: Session) -> int:
    for port in avd.port_candidates(_answer(session, session.adb, "devices")):
        if session.host.port_is_free(port) and session.host.port_is_free(port + 1):
            return port
    raise Failed(f"no free port pair in {avd.PORTS.start}-{avd.PORTS.stop - 1}")


def _stop(child: Child) -> None:
    child.send_signal(signal.SIGTERM)
    if child.wait_up_to(STOP_SECONDS) is None:
        say(f"pid {child.pid} ignored SIGTERM for {STOP_SECONDS:.0f} s: killing it")
        child.send_signal(signal.SIGKILL)
        if child.wait_up_to(STOP_SECONDS) is None:
            say(f"pid {child.pid} is STILL running: kill it by hand")


@dataclass(frozen=True)
class Running:
    child: Child
    port: int


def _me(session: Session) -> avd.Holder:
    return avd.Holder(session.host.pid(), f"{session.context.config.emulator.avd} for {session.context.directory}")


def _hold(session: Session, holder: avd.Holder) -> None:
    session.context.files.write_text(session.record, holder.text())


class Start(enum.Enum):
    BOOT = "boot"
    LOAD = "load"


@contextlib.contextmanager
def _emulator(session: Session, start: Start) -> Generator[Running, None, None]:
    """An emulator that is stopped, by its own pid, however the block ends."""
    _check_signals(session)
    name, port = session.context.config.emulator.avd, _free_port(session)
    words = (avd.boot_words if start is Start.BOOT else avd.load_words)(name, port)
    child = session.context.runner.start(Command([session.emulator, *words], session.context.root, log=session.log))
    try:
        _hold(session, replace(_me(session), emulator=child.pid, port=port, avd=name))
        yield Running(child, port)
    finally:
        _stop(child)
        _hold(session, _me(session))


def _tail(session: Session) -> str:
    return "\n".join(text_of(session.context.files, session.log).splitlines()[-8:])


def _booted(session: Session, running: Running, seconds: float) -> None:
    deadline = session.host.monotonic() + seconds
    while _adb(session, running.port, "shell", "getprop", "sys.boot_completed") != "1":
        _check_signals(session)
        if running.child.wait_up_to(0) is not None:
            if avd.LOAD_FAILED in text_of(session.context.files, session.log):
                raise Stale()
            raise Failed(f"the emulator exited before it had booted ({session.log}):\n{_tail(session)}")
        if session.host.monotonic() > deadline:
            raise Failed(f"not booted after {seconds:.0f} s ({session.log}):\n{_tail(session)}")
        _pause(session, 1.0)


def _calm(session: Session, running: Running) -> None:
    deadline = session.host.monotonic() + CALM_SECONDS
    samples: List[float] = []
    while not avd.is_calm(samples):
        if session.host.monotonic() > deadline:
            raise Failed(f"not calm after {CALM_SECONDS:.0f} s: the state is not worth saving")
        used = _answer(session, "ps", "-o", "time=", "-p", str(running.child.pid))
        if not used:
            raise Failed(f"the emulator is gone ({session.log}):\n{_tail(session)}")
        samples.append(avd.processor_seconds(used))
        _pause(session, avd.CALM_WINDOW)


def _save(session: Session, running: Running) -> None:
    scale = "1" if avd.checked(session.context.config.emulator) is avd.Animations.ON else "0"
    for setting in SCALES:
        _adb(session, running.port, "shell", "settings", "put", "global", setting, scale)
    _calm(session, running)
    _adb(session, running.port, "shell", "input", "keyevent", "KEYCODE_HOME")
    answer = _adb(session, running.port, "emu", "avd", "snapshot", "save", avd.SNAPSHOT, timeout=SAVE_SECONDS)
    if "OK" not in answer.split() or not _found(session).snapshot:
        raise Failed(f"the state was not saved: {answer or 'no answer'}")


def _prepare(session: Session) -> None:
    """Makes the AVD anew and saves its calm state; the stamp is written last, so a half-made one reads as stale."""
    files, wanted, directory = session.context.files, session.context.config.emulator, session.directory
    if avd.runs_avd(_answer(session, "ps", "-axo", "pid=,args=").splitlines(), wanted.avd):
        raise Failed(f"an emulator of {wanted.avd} is running: stop it before it is made anew")
    stamp = _wanted_stamp(session)
    files.remove_tree(directory)
    files.write_text(f"{directory}/mobile-tools.txt", avd.MARK + "\n")
    files.write_text(f"{directory}/config.ini", avd.config_ini(wanted))
    files.write_text(session.pointer, avd.pointer_ini(directory, wanted))
    started = session.host.monotonic()
    say(f"preparing {wanted.avd}: a full boot, then saving it calm (some minutes)")
    with _emulator(session, Start.BOOT) as running:
        _booted(session, running, BOOT_SECONDS)
        _save(session, running)
    files.write_text(f"{directory}/mobile-tools.txt", stamp)
    say(f"prepared {wanted.avd} in {session.host.monotonic() - started:.0f} s")


def _refuse_foreign(session: Session, state: avd.State) -> None:
    if state is avd.State.FOREIGN:
        raise Failed(f"{session.directory} was not made by this tool and is left alone: name another [emulator] avd, "
                     "or delete it yourself")


def _ready(session: Session) -> None:
    """Refuses a foreign AVD; prepares a missing or stale one, saying why."""
    found, wanted_stamp = _found(session), _wanted_stamp(session)
    state = avd.judge(found, wanted_stamp)
    _refuse_foreign(session, state)
    if state is avd.State.STALE:
        say(f"the saved state is stale ({avd.why_stale(found, wanted_stamp)}): rebuilding")
    if state is not avd.State.READY:
        _prepare(session)


def _skew(session: Session, running: Running) -> Optional[float]:
    return avd.clock_skew(session.host.now(), _adb(session, running.port, "shell", "date", "+%s"))


def _clock(session: Session, running: Running) -> None:
    deadline = session.host.monotonic() + CLOCK_SECONDS
    skew = _skew(session, running)
    while skew is None or abs(skew) > avd.CLOCK_TOLERANCE:
        if session.host.monotonic() > deadline:
            behind = "unreadable" if skew is None else f"{skew:.0f} s behind this machine's"
            raise Failed(f"the guest's clock is {behind} after loading the saved state: run `emulator prepare`")
        _pause(session, 1.0)
        skew = _skew(session, running)


@dataclass(frozen=True)
class Request:
    command: Sequence[str]
    reverse: Sequence[int]
    timeout: float
    wait: float


def _await(session: Session, child: Child, timeout: float) -> int:
    deadline = session.host.monotonic() + timeout
    status = child.wait_up_to(1.0)
    while status is None:
        _check_signals(session)
        if session.host.monotonic() > deadline:
            raise Failed(f"the command ran past {timeout:.0f} s", TIMED_OUT)
        status = child.wait_up_to(1.0)
    return exit_status(status)


def _command(session: Session, running: Running, request: Request) -> int:
    for port in request.reverse:
        words = (session.adb, "-s", avd.serial(running.port), "reverse", f"tcp:{port}", f"tcp:{port}")
        done = session.context.runner.run(Command(words, session.context.root, Stream.CAPTURED, timeout=ADB_SECONDS))
        if done.code != 0:  # its words on success differ between adb versions
            raise Failed(f"adb reverse of port {port} failed: {done.output.strip()}")
    path = f"{session.sdk}/platform-tools:{session.context.environment.get('PATH', '/usr/bin:/bin')}"
    environment = {"ANDROID_SERIAL": avd.serial(running.port), "PATH": path}
    child = session.context.runner.start(Command(list(request.command), session.context.directory,
                                                 environment=environment, group=Group.OWN))
    try:
        return _await(session, child, request.timeout)
    finally:
        if child.wait_up_to(0) is None:
            _stop(child)


def _from_saved(session: Session, request: Request) -> int:
    started = session.host.monotonic()
    with _emulator(session, Start.LOAD) as running:
        _booted(session, running, LOAD_SECONDS)
        _clock(session, running)
        say(f"{avd.serial(running.port)} is up from the saved state after {session.host.monotonic() - started:.0f} s")
        return _command(session, running, request)


def _run_command(session: Session, request: Request) -> int:
    _ready(session)
    try:
        return _from_saved(session, request)
    except Stale:
        say(f"the saved state no longer loads ({session.log}): rebuilding once")
        _prepare(session)
    try:
        return _from_saved(session, request)
    except Stale:
        raise Failed(f"the state just saved does not load either ({session.log}):\n{_tail(session)}") from None


def _reap(session: Session) -> None:
    """A holder that was killed could not stop its emulator: its successor does."""
    holder = avd.holder_of(text_of(session.context.files, session.record))
    if holder is None or not holder.emulator:
        return
    if avd.is_the_holders(holder, _answer(session, "ps", "-o", "args=", "-p", str(holder.emulator))):
        say(f"stopping emulator pid {holder.emulator}, left running by pid {holder.pid} which is gone")
        _answer(session, "kill", "-9", str(holder.emulator))


def _holder_named(session: Session) -> str:
    holder = avd.holder_of(text_of(session.context.files, session.record))
    return f"pid {holder.pid} ({holder.what})" if holder else "another process"


@contextlib.contextmanager
def _the_one_emulator(session: Session, wait: float) -> Generator[None, None, None]:
    path = os.path.join(session.state, "emulator.lock")
    deadline, told = session.host.monotonic() + wait, -60.0
    held = session.host.try_lock(path)
    while held is None:
        if session.host.monotonic() >= deadline:
            raise Failed(f"{_holder_named(session)} still holds the emulator after {wait:.0f} s")
        if session.host.monotonic() - told >= 60:
            say(f"waiting: {_holder_named(session)} holds the emulator")
            told = session.host.monotonic()
        _pause(session, 2.0)
        held = session.host.try_lock(path)
    try:
        _reap(session)
        _hold(session, _me(session))
        yield
    finally:
        session.context.files.remove(session.record)
        held.release()


def parsed(arguments: Sequence[str], configured: Sequence[int]) -> Optional[Request]:
    """None for `prepare`; what `run` was asked otherwise. Anything else ends the program with the usage."""
    words = list(arguments)
    split = words.index("--") if "--" in words else len(words)
    parser = argparse.ArgumentParser(prog="emulator")
    parser.add_argument("action", choices=("prepare", "run"))
    parser.add_argument("--reverse", type=int, action="append", default=list(configured))
    parser.add_argument("--timeout", type=float, default=TIMEOUT_SECONDS)
    parser.add_argument("--wait", type=float, default=WAIT_SECONDS)
    options = parser.parse_args(words[:split])
    command = words[split + 1:]
    if (options.action == "run") != bool(command):
        parser.error("run takes `-- <command...>`; prepare takes none")
    return Request(command, options.reverse, options.timeout, options.wait) if command else None


def _do(session: Session, request: Optional[Request]) -> int:
    _require(session)
    with _the_one_emulator(session, request.wait if request else WAIT_SECONDS):
        if request is not None:
            return _run_command(session, request)
        _refuse_foreign(session, avd.judge(_found(session), _wanted_stamp(session)))
        _prepare(session)
        return 0


def run(context: Context, host: Host, arguments: Sequence[str]) -> int:
    request = parsed(arguments, context.config.emulator.reverse_ports)
    if not (context.config.emulator.avd and context.config.emulator.system_image):
        say("not configured: set [emulator] avd and system_image in mobile-tools.toml")
        return NOT_CONFIGURED
    host.watch_signals()
    try:
        avd.checked(context.config.emulator)
        return _do(Session(context, host, sdk_directory(context)), request)
    except Failed as failed:
        say(str(failed))
        return failed.code
    except avd.Unusable as unusable:
        say(str(unusable))
        return 2

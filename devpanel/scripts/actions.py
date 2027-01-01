"""What a button does: the four action kinds a config can name, each parsed into a frozen dataclass."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Dict, Optional, Tuple, Union

from reader import ConfigError, Node


@dataclass(frozen=True)
class Environment:
    """What an action sets for its children before it runs."""
    forced: Dict[str, str]
    defaults: Dict[str, str]
    java: str


@dataclass(frozen=True)
class SourceText:
    """Text that must appear under a path of the checkout, e.g. the name of the app's test hook."""
    path: str
    text: str


@dataclass(frozen=True)
class Preconditions:
    """What must hold before a device action starts."""
    port: Optional[int]
    source: Optional[SourceText]


@dataclass(frozen=True)
class ReverseIfLocal:
    url_env: str
    port_env: str
    port: int


@dataclass(frozen=True)
class Install:
    """Install and launch an APK ourselves; without it the Gradle command does both."""
    apk: str
    app_id: str
    component: str
    reverse_port: Optional[int]
    reverse_if_local: Optional[ReverseIfLocal]
    launch_extras: Dict[str, str]
    restart: bool


@dataclass(frozen=True)
class Android:
    env: Environment
    directory: str
    command: Tuple[str, ...]
    serial_arg: str
    install: Optional[Install]
    requires: Preconditions


@dataclass(frozen=True)
class Team:
    env: str
    local_key: str
    keychain: bool


@dataclass(frozen=True)
class Ios:
    env: Environment
    project: str
    scheme: str
    configuration: str
    derived_data: str
    every_device: bool
    device_env: str
    generic_destination: bool
    build_args: Tuple[str, ...]
    team: Optional[Team]
    bundle_id: str
    wait_when_locked: bool
    skip_build_if_unchanged: Tuple[str, ...]
    launch_env: Dict[str, str]
    restart: bool
    requires: Preconditions


@dataclass(frozen=True)
class Command:
    env: Environment
    directory: str
    command: Tuple[str, ...]
    free_ports: Tuple[int, ...]
    lan_relay: Optional[int]


@dataclass(frozen=True)
class FreePorts:
    ports: Tuple[int, ...]


Action = Union[Android, Ios, Command, FreePorts]


def _environment(node: Node) -> Environment:
    return Environment(node.table("env"), node.table("env_defaults"), node.text("java", ""))


def _preconditions(node: Node) -> Preconditions:
    source = node.child("requires_source")
    if source is None:
        return Preconditions(node.maybe_number("requires_port"), None)
    wanted = SourceText(source.text("path"), source.text("text"))
    source.done()
    return Preconditions(node.maybe_number("requires_port"), wanted)


def _reverse_if_local(node: Optional[Node]) -> Optional[ReverseIfLocal]:
    if node is None:
        return None
    parsed = ReverseIfLocal(node.text("url_env"), node.text("port_env"), node.number("port"))
    node.done()
    return parsed


def _install(node: Optional[Node]) -> Optional[Install]:
    if node is None:
        return None
    parsed = Install(node.text("apk"), node.text("app_id"), node.text("component"), node.maybe_number("reverse_port"),
                     _reverse_if_local(node.child("reverse_if_local")), node.table("launch_extras"),
                     node.flag("restart"))
    node.done()
    return parsed


def _android(node: Node) -> Android:
    return Android(_environment(node), node.text("dir"), node.texts("command"), node.text("serial_arg", ""),
                   _install(node.child("install")), _preconditions(node))


def _team(node: Optional[Node]) -> Optional[Team]:
    if node is None:
        return None
    parsed = Team(node.text("env"), node.text("local_key", ""), node.flag("keychain"))
    node.done()
    return parsed


def _one_of(node: Node, key: str, first: str, second: str) -> bool:
    """Whether `key` holds `second`; `first` is the default."""
    value = node.text(key, first)
    if value not in (first, second):
        raise ConfigError(f"{node.where}: {key} must be {first} or {second}")
    return value == second


def _ios(node: Node) -> Ios:
    return Ios(
        env=_environment(node), project=node.text("project"), scheme=node.text("scheme"),
        configuration=node.text("configuration", "Debug"), derived_data=node.text("derived_data"),
        every_device=_one_of(node, "devices", "cabled", "all"), device_env=node.text("device_env", ""),
        generic_destination=_one_of(node, "destination", "device", "generic"),
        build_args=node.texts("build_args", ()), team=_team(node.child("team")),
        bundle_id=node.text("bundle_id", ""), wait_when_locked=not _one_of(node, "locked", "wait", "skip"),
        skip_build_if_unchanged=node.texts("skip_build_if_unchanged", ()), launch_env=node.table("launch_env"),
        restart=node.flag("restart"), requires=_preconditions(node))


def _command(node: Node) -> Command:
    port = node.maybe_number("free_port")
    return Command(_environment(node), node.text("dir", "."), node.texts("command"), () if port is None else (port,),
                   node.maybe_number("lan_relay"))


KINDS: Dict[str, Callable[[Node], Action]] = {
    "android": _android,
    "ios": _ios,
    "command": _command,
    "free-port": lambda node: FreePorts((node.number("port"),)),
}


def parse_action(node: Node) -> Action:
    kind = node.text("kind")
    if kind not in KINDS:
        raise ConfigError(f"{node.where}: unknown kind {kind}")
    action = KINDS[kind](node)
    node.done()
    return action

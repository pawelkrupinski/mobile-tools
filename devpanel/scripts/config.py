"""One product's panel, read from its JSON config file. Everything product-specific is in that file."""
from __future__ import annotations

import json
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Dict, List, Sequence, Tuple, cast

from actions import Action, Command, FreePorts, parse_action
from reader import ConfigError, Node

__all__ = ["Button", "Config", "ConfigError", "Console", "Variant", "load", "parse"]


@dataclass(frozen=True)
class Console:
    id: str
    title: str
    clears_on_run: bool


@dataclass(frozen=True)
class Variant:
    """A second way to run a button (the panel offers it on long press)."""
    id: str
    title: str
    action: Action


@dataclass(frozen=True)
class Button:
    id: str
    title: str
    subtitle: str
    console: str
    action: Action
    variants: Tuple[Variant, ...]


@dataclass(frozen=True)
class Config:
    name: str
    header: str
    display_name: str
    bundle_id: str
    menu_bar_title: str
    repo_root: str
    local_config: str
    env_defaults: Dict[str, str]
    consoles: Tuple[Console, ...]
    buttons: Tuple[Button, ...]


def _merge(base: Dict[str, object], override: Dict[str, object]) -> Dict[str, object]:
    merged = dict(base)
    for key, value in override.items():
        old = merged.get(key)
        if isinstance(value, dict) and isinstance(old, dict):
            merged[key] = _merge(cast(Dict[str, object], old), cast(Dict[str, object], value))
        else:
            merged[key] = value
    return merged


def _variant(node: Node, base: Node) -> Variant:
    override = node.child("override")
    if override is None:
        raise ConfigError(f"{node.where}: override is missing")
    merged = Node(_merge(base.raw, override.raw), node.where)
    variant = Variant(node.text("id"), node.text("title"), parse_action(merged))
    node.done()
    return variant


def _button(node: Node) -> Button:
    action = node.child("action")
    if action is None:
        raise ConfigError(f"{node.where}: action is missing")
    button = Button(node.text("id"), node.text("title"), node.text("subtitle"), node.text("console"),
                    parse_action(action), tuple(_variant(v, action) for v in node.children("variants")))
    node.done()
    return button


def _console(node: Node) -> Console:
    console = Console(node.text("id"), node.text("title"), node.flag("clears_on_run"))
    node.done()
    return console


def _service(node: Node) -> Tuple[Console, Button]:
    """A long-running command with a console of its own. To the runner it is one more button, whose `stop` variant
    (the panel's Stop all) frees its ports."""
    action = node.child("action")
    parsed = None if action is None else parse_action(action)
    if not isinstance(parsed, Command) or parsed.free_ports:
        raise ConfigError(f"{node.where}: action must be a command, its ports in the service's ports")
    if not node.text("open_url", "http://").startswith(("http://", "https://")):
        raise ConfigError(f"{node.where}: open_url must be an http or https address")
    name, title, ports = node.text("id"), node.text("title"), node.numbers("ports")
    button = Button(name, title, node.text("subtitle"), name, replace(parsed, free_ports=ports),
                    (Variant("stop", "Stop", FreePorts(ports)),))
    node.done()
    return Console(name, title, clears_on_run=False), button


def _unique(ids: Sequence[str], what: str) -> None:
    for name in ids:
        if ids.count(name) > 1:
            raise ConfigError(f"{what} {name} is named twice")


def _check(consoles: Sequence[Console], buttons: List[Button]) -> None:
    _unique([console.id for console in consoles], "console")
    _unique([button.id for button in buttons], "button")
    known = {console.id for console in consoles}
    for button in buttons:
        if button.console not in known:
            raise ConfigError(f"button {button.id}: no console {button.console}")


def parse(raw: object, where: str = "config") -> Config:
    node = Node(raw, where)
    services = [_service(child) for child in node.children("services")]
    consoles = [_console(child) for child in node.children("consoles")] + [console for console, _ in services]
    buttons = [_button(child) for child in node.children("buttons")] + [button for _, button in services]
    _check(consoles, buttons)
    config = Config(
        name=node.text("name"), header=node.text("header"), display_name=node.text("display_name"),
        bundle_id=node.text("bundle_id"), menu_bar_title=node.text("menu_bar_title", ""),
        repo_root=node.text("repo_root"), local_config=node.text("local_config", "devpanel.local.json"),
        env_defaults=node.table("env_defaults"), consoles=tuple(consoles), buttons=tuple(buttons))
    node.done()
    return config


def load(path: Path) -> Config:
    try:
        raw: object = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ConfigError(f"{path}: {error}") from error
    return parse(raw, path.name)

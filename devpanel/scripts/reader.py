"""Strict, typed reading of a JSON object: every key is asked for by type, and a key nobody asked for is an error."""
from __future__ import annotations

from typing import Dict, List, Optional, Set, Tuple, Type, TypeVar, cast

T = TypeVar("T")


class ConfigError(Exception):
    """A config file says something the panel cannot use; the message names the key."""


class Node:
    def __init__(self, raw: object, where: str) -> None:
        if not isinstance(raw, dict):
            raise ConfigError(f"{where}: expected an object")
        self.raw = cast(Dict[str, object], raw)
        self.where = where
        self._read: Set[str] = set()

    def _get(self, key: str, kind: Type[T], default: Optional[T]) -> T:
        self._read.add(key)
        value = self.raw.get(key)
        if value is None:
            if default is None:
                raise ConfigError(f"{self.where}: {key} is missing")
            return default
        # bool is an int to isinstance, and "true" is no port number.
        if not isinstance(value, kind) or (kind is int and isinstance(value, bool)):
            raise ConfigError(f"{self.where}: {key} must be a {kind.__name__}")
        return value

    def text(self, key: str, default: Optional[str] = None) -> str:
        return self._get(key, str, default)

    def flag(self, key: str) -> bool:
        return self._get(key, bool, False)

    def number(self, key: str) -> int:
        return self._get(key, int, None)

    def maybe_number(self, key: str) -> Optional[int]:
        return self.number(key) if key in self.raw else self._skip(key)

    def _skip(self, key: str) -> None:
        self._read.add(key)

    def texts(self, key: str, default: Optional[Tuple[str, ...]] = None) -> Tuple[str, ...]:
        items = cast(List[object], self._get(key, list, None if default is None else list(default)))
        if not all(isinstance(item, str) for item in items):
            raise ConfigError(f"{self.where}: {key} must be a list of strings")
        return tuple(cast(List[str], items))

    def numbers(self, key: str) -> Tuple[int, ...]:
        items = cast(List[object], self._get(key, list, []))
        if not all(isinstance(item, int) and not isinstance(item, bool) for item in items):
            raise ConfigError(f"{self.where}: {key} must be a list of numbers")
        return tuple(cast(List[int], items))

    def table(self, key: str) -> Dict[str, str]:
        node = self.child(key)
        if node is None:
            return {}
        return {name: node.text(name) for name in node.raw}

    def child(self, key: str) -> Optional["Node"]:
        self._read.add(key)
        value = self.raw.get(key)
        return None if value is None else Node(value, f"{self.where}.{key}")

    def children(self, key: str) -> List["Node"]:
        items = cast(List[object], self._get(key, list, []))
        return [Node(item, f"{self.where}.{key}[{index}]") for index, item in enumerate(items)]

    def done(self) -> None:
        unknown = sorted(set(self.raw) - self._read)
        if unknown:
            raise ConfigError(f"{self.where}: unknown key {', '.join(unknown)}")

"""signed <command...>: the command, run in the Android directory, only when every release-signing variable the product
lists is set. It reads no key and writes none: whoever holds them (the release lane, CI) puts them in the environment."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Mapping, Optional, Sequence

from mobile_tools.context import NOT_CONFIGURED, Context
from mobile_tools.system import Command


@dataclass(frozen=True)
class Refusal:
    said: str
    code: int


def refusal(listed: Sequence[str], environment: Mapping[str, str], arguments: Sequence[str]) -> Optional[Refusal]:
    absent = [name for name in listed if not environment.get(name)]
    if not listed:
        return Refusal("signing: not configured -- the product lists no [android] signing_variables", NOT_CONFIGURED)
    if absent:
        return Refusal(f"signing: not configured -- set {', '.join(absent)}", NOT_CONFIGURED)
    return None if arguments else Refusal("usage: signed <command...>", 2)


def _refused(found: Refusal) -> int:
    print(found.said)
    return found.code


def run(context: Context, arguments: Sequence[str]) -> int:
    android = context.config.android
    found = refusal(android.signing_variables, context.environment, arguments)
    if found:
        return _refused(found)
    return context.runner.run(Command(list(arguments), f"{context.root}/{android.directory}")).code

"""tag <ios|android> <version> [sha]: force-tag `mobile-<platform>-<version>` at the commit that produced a shipped build
and push that tag. Best effort: the store upload it records has already happened, so neither failure fails the caller."""
from __future__ import annotations

from typing import Optional, Sequence, Tuple

from mobile_tools.context import Context
from mobile_tools.system import Command, Stream

USAGE = "usage: tag <ios|android> <version> [sha]"


def _git(context: Context, *words: str) -> int:
    return context.runner.run(Command(["git", *words], context.root, Stream.CAPTURED)).code


def asked(arguments: Sequence[str]) -> Optional[Tuple[str, str]]:
    """(tag name, commit), or None on bad usage."""
    if len(arguments) not in (2, 3) or arguments[0] not in ("ios", "android"):
        return None
    return f"mobile-{arguments[0]}-{arguments[1]}", arguments[2] if len(arguments) == 3 else "HEAD"


def _push(context: Context, name: str) -> int:
    if _git(context, "push", "-f", "origin", name) != 0:
        print(f"could not push tag {name} -- push it by hand: git push -f origin {name}")
    return 0


def _tag(context: Context, name: str, sha: str) -> int:
    if _git(context, "tag", "--no-sign", "-f", name, sha) != 0:
        print(f"could not create tag {name} locally -- not pushing")
        return 0
    return _push(context, name)


def _usage() -> int:
    print(USAGE)
    return 2


def run(context: Context, arguments: Sequence[str]) -> int:
    found = asked(arguments)
    return _tag(context, *found) if found else _usage()

"""mobile-tools <command> [arguments...]: the composition root. Run from anywhere inside the product's checkout; the
config is the nearest `mobile-tools.toml` at or above the current directory, or the one in $MOBILE_TOOLS_PRODUCT.

  version  tag  signed  ios-release  compile-check  simulators  destination  screenshots
  devtest  devtest-shuffled  swift-shuffled  emulator"""
from __future__ import annotations

from typing import Callable, Dict, Sequence

from mobile_tools import (compile_check, destination, devtest, devtest_shuffled, emulator, ios_release, screenshots,
                          signing, simulators, swift_shuffled, tag, version)
from mobile_tools import live
from mobile_tools.config import parse
from mobile_tools.context import Context
from mobile_tools.live import SystemFiles, SystemHost, SystemRunner
from mobile_tools.system import text_of

FILE = "mobile-tools.toml"
COMMANDS: Dict[str, Callable[[Context, Sequence[str]], int]] = {
    "version": version.run, "tag": tag.run, "signed": signing.run, "ios-release": ios_release.run,
    "compile-check": compile_check.run, "simulators": simulators.run, "destination": destination.run,
    "screenshots": screenshots.run,
    "emulator": lambda context, arguments: emulator.run(context, SystemHost(), arguments),
    "devtest": devtest.run, "devtest-shuffled": devtest_shuffled.run, "swift-shuffled": swift_shuffled.run,
}


def _context() -> Context:
    directory, environment = live.current_directory(), live.environment()
    root = environment.get("MOBILE_TOOLS_PRODUCT") or live.checkout_root(directory, FILE)
    files = SystemFiles()
    config = parse(text_of(files, f"{root}/{FILE}"))
    return Context(config, files, SystemRunner(), environment, root, directory)


def main(argv: Sequence[str]) -> int:
    if not argv or argv[0] not in COMMANDS:
        print(__doc__)
        return 2
    return COMMANDS[argv[0]](_context(), argv[1:])

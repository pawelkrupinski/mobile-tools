#!/usr/bin/env python3
"""Write the .app's Info.plist from the product's config:  bundle.py <config.json> <Info.plist>"""
from __future__ import annotations

import plistlib
import sys
from pathlib import Path
from typing import Dict, Union

from config import Config, ConfigError, load
from machine import Host

RUNNER = Path(__file__).resolve().parent / "devpanel.py"


def info(config: Config, config_path: Path) -> Dict[str, Union[str, bool]]:
    return {
        "CFBundleName": "DevPanel", "CFBundleDisplayName": config.display_name,
        "CFBundleIdentifier": config.bundle_id, "CFBundleVersion": "1", "CFBundleShortVersionString": "1.0",
        "CFBundlePackageType": "APPL", "CFBundleExecutable": "DevPanel", "LSUIElement": True,
        "LSMinimumSystemVersion": "12.0", "DevPanelRunner": str(RUNNER), "DevPanelConfig": str(config_path),
    }


def main(argv: "list[str]") -> int:
    if len(argv) != 2:
        print("usage: bundle.py <config.json> <Info.plist>", file=sys.stderr)
        return 2
    config_path = Path(argv[0]).resolve()
    try:
        config = load(config_path)
    except ConfigError as error:
        print(f"✗ {error}", file=sys.stderr)
        return 2
    Host().write_bytes(argv[1], plistlib.dumps(info(config, config_path)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

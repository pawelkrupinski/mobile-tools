"""What every command is handed, built once at the composition root (cli.py)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Mapping

from mobile_tools.config import Config
from mobile_tools.system import Files, Runner

NOT_CONFIGURED = 3  # the exit of a release or signing step whose credentials or identifiers were not supplied


@dataclass(frozen=True)
class Context:
    config: Config
    files: Files
    runner: Runner
    environment: Mapping[str, str]
    root: str       # the product: where mobile-tools.toml is
    directory: str  # where the caller stands: a command the caller names runs there

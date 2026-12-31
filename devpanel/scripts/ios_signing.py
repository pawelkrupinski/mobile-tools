"""Which development team signs a device build. Never written in a config file."""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Dict, cast

from actions import Team
from host import Context, warn


def _from_local(path: Path, key: str) -> str:
    if not key or not path.is_file():
        return ""
    try:
        document: object = json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        warn(f"✗ {path} is not valid JSON")
        return ""
    value = cast(Dict[str, object], document).get(key) if isinstance(document, dict) else None
    return value if isinstance(value, str) else ""


def _from_keychain(ctx: Context) -> str:
    """The team (certificate OU) of the first "Apple Development" identity in the login keychain."""
    identities = ctx.host.capture(["security", "find-identity", "-v", "-p", "codesigning"])[1]
    name = re.search(r'"([^"]*Apple Development[^"]*)"', identities)
    if name is None:
        return ""
    pem = ctx.host.capture(["security", "find-certificate", "-c", name.group(1), "-p"])[1]
    subject = ctx.host.capture(["openssl", "x509", "-noout", "-subject", "-nameopt", "multiline"], stdin=pem)[1]
    unit = re.search(r"^ *organizationalUnitName *= *(\S+)", subject, re.M)
    return unit.group(1) if unit else ""


def resolve_team(ctx: Context, team: Team, local_config: str) -> str:
    """The environment variable, else the gitignored local file, else (when allowed) the keychain; "" and an
    explanation when none names a team."""
    path = ctx.config_dir / local_config
    found = ctx.env.get(team.env) or _from_local(path, team.local_key)
    if not found and team.keychain:
        found = _from_keychain(ctx)
    if not found:
        where = f'put {{"{team.local_key}": "<team id>"}} in {path}, or ' if team.local_key else ""
        warn(f"✗ iOS signing is not configured: {where}set {team.env}."
             + (" (No Apple Development identity is in the keychain either.)" if team.keychain else ""))
    return found

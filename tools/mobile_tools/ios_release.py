"""ios-release [--no-upload]: test, archive, export, validate and upload the iOS app, then tag the commit.

Needs [ios] bundle_id, team_id, provisioning_profile and, in the environment under [ios] key_prefix, the App Store
Connect key: APP_STORE_KEY_ID, APP_STORE_ISSUER_ID and APP_STORE_KEY_P8 (the .p8's text), as the release lane's
`secrets run` hands them over. Without them: "not configured", exit 3, nothing run. The key is a file only while altool
may read it. Each step's output is <ios>/build/release/<step>.log; the lane reads the Delivery UUID out of upload.log.
The version is the version file's; this never sets it."""
from __future__ import annotations

import plistlib
import signal
from dataclasses import dataclass, field
from functools import partial
from itertools import filterfalse
from types import FrameType
from typing import Dict, List, Mapping, Optional, Sequence

from mobile_tools import tag, version
from mobile_tools.context import NOT_CONFIGURED, Context
from mobile_tools.system import Command, Stream

KEYS = ("APP_STORE_KEY_ID", "APP_STORE_ISSUER_ID", "APP_STORE_KEY_P8")
IDENTIFIERS = ("project", "scheme", "bundle_id", "team_id", "provisioning_profile")


@dataclass(frozen=True)
class Key:
    """The App Store Connect key, and the directory altool finds its .p8 in."""
    id: str
    issuer: str
    directory: str


@dataclass(frozen=True)
class Step:
    name: str
    argv: Sequence[str]
    environment: Mapping[str, str] = field(default_factory=dict[str, str])


def key_names(context: Context) -> List[str]:
    return [context.config.ios.key_prefix + name for name in KEYS]


def not_configured(context: Context) -> List[str]:
    return [f"[ios] {name}" for name in IDENTIFIERS if not getattr(context.config.ios, name)] + \
        [name for name in key_names(context) if not context.environment.get(name)]


def export_options(team: str, bundle: str, profile: str) -> str:
    return plistlib.dumps({"method": "app-store-connect", "teamID": team, "signingStyle": "manual",
                           "provisioningProfiles": {bundle: profile}, "uploadSymbols": True,
                           "destination": "export"}).decode()


def _numbers(dotted: str) -> List[int]:
    return [int(part) for part in dotted.strip().split(".") if part.isdigit()]


def _refusal(context: Context) -> str:
    """Why nothing may be built: an SDK older than the floor, or a tree the tag would not describe."""
    minimum = context.config.ios.minimum_sdk
    sdk = context.runner.run(Command(["xcrun", "--sdk", "iphoneos", "--show-sdk-version"], context.root,
                                     Stream.CAPTURED)).output
    if minimum and _numbers(sdk) < _numbers(minimum):
        return f"the iOS SDK is {sdk.strip() or 'unknown'}, the release needs {minimum} or newer"
    dirty = context.runner.run(Command(["git", "status", "--porcelain"], context.root, Stream.CAPTURED)).output
    return "the working tree is dirty: the tag would not name what was built" if dirty.strip() else ""


def _steps(context: Context, build: str, key: Key, upload: bool) -> List[Step]:
    ios = context.config.ios
    altool = ["-f", f"{build}/export/{ios.scheme}.ipa", "-t", "ios", "--apiKey", key.id, "--apiIssuer", key.issuer]
    keys: Dict[str, str] = {"API_PRIVATE_KEYS_DIR": key.directory}
    number = version.version_code(version.current(context))
    steps = [
        Step("test", ["swift", "test", "--package-path", ios.directory]),
        Step("archive", ["xcodebuild", "archive", "-project", ios.project, "-scheme", ios.scheme, "-destination",
                         "generic/platform=iOS", "-archivePath", f"{build}/app.xcarchive", "CODE_SIGN_STYLE=Manual",
                         f"DEVELOPMENT_TEAM={ios.team_id}", f"PROVISIONING_PROFILE_SPECIFIER={ios.provisioning_profile}",
                         "CODE_SIGN_IDENTITY=Apple Distribution", f"CURRENT_PROJECT_VERSION={number}"]),
        # The export packs the ipa with the first rsync on PATH, and a Homebrew rsync 3 makes it "Copy failed".
        Step("export", ["xcodebuild", "-exportArchive", "-archivePath", f"{build}/app.xcarchive", "-exportPath",
                        f"{build}/export", "-exportOptionsPlist", f"{build}/ExportOptions.plist"],
             {"PATH": f"/usr/bin:{context.environment.get('PATH', '/bin')}"}),
        Step("validate", ["xcrun", "altool", "--validate-app", *altool], keys),
        Step("upload", ["xcrun", "altool", "--upload-app", *altool], keys),
    ]
    return steps if upload else steps[:-1]


def _passed(context: Context, build: str, step: Step) -> bool:
    print(f"▸ {step.name}", flush=True)
    done = context.runner.run(Command(step.argv, context.root, Stream.CAPTURED, step.environment))
    context.files.write_text(f"{build}/{step.name}.log", done.output)
    print(f"✓ {step.name}" if done.code == 0 else f"✗ {step.name} failed -- see {build}/{step.name}.log", flush=True)
    return done.code == 0


def _build(context: Context, key: Key, upload: bool) -> bool:
    ios = context.config.ios
    build = f"{context.root}/{ios.directory}/build/release"
    context.files.remove_tree(build)
    context.files.write_text(f"{build}/ExportOptions.plist",
                             export_options(ios.team_id, ios.bundle_id, ios.provisioning_profile))
    steps = _steps(context, build, key, upload)
    return next(filterfalse(partial(_passed, context, build), steps), None) is None  # stops at the first failure


def _ended(number: int, _frame: Optional[FrameType]) -> None:
    raise SystemExit(128 + number)  # so that the key's directory is removed on the way out


def _build_with_key(context: Context, upload: bool) -> bool:
    key_id, issuer, text = (context.environment[name] for name in key_names(context))
    signal.signal(signal.SIGTERM, _ended)
    directory = context.files.private_directory()
    try:
        context.files.write_text(f"{directory}/AuthKey_{key_id}.p8", text)
        return _build(context, Key(key_id, issuer, directory), upload)
    finally:
        context.files.remove_tree(directory)


def _tagged(context: Context, upload: bool) -> int:
    return tag.run(context, ["ios", version.current(context)]) if upload else 0


def _build_and_tag(context: Context, upload: bool) -> int:
    return _tagged(context, upload) if _build_with_key(context, upload) else 1


def _said(line: str, code: int) -> int:
    print(f"ios-release: {line}")
    return code


def _release(context: Context, upload: bool) -> int:
    refusal = _refusal(context)
    return _said(refusal, 1) if refusal else _build_and_tag(context, upload)


def run(context: Context, arguments: Sequence[str]) -> int:
    absent = not_configured(context)
    if absent:
        return _said(f"not configured -- supply {', '.join(absent)}", NOT_CONFIGURED)
    return _release(context, "--no-upload" not in arguments)

"""ios-release [--no-upload]: test, archive, export, validate and upload the iOS app, then tag the commit.

Needs [ios] bundle_id, team_id, provisioning_profile and the App Store Connect key in the environment:
APP_STORE_KEY_ID, APP_STORE_ISSUER_ID, API_PRIVATE_KEYS_DIR (holding AuthKey_<id>.p8; the release lane supplies them).
Without them: "not configured", exit 3, nothing run. The version is the version file's; this never sets it."""
from __future__ import annotations

import plistlib
from functools import partial
from itertools import filterfalse
from typing import List, Sequence

from mobile_tools import tag, version
from mobile_tools.context import NOT_CONFIGURED, Context
from mobile_tools.system import Command, Stream

KEYS = ("APP_STORE_KEY_ID", "APP_STORE_ISSUER_ID", "API_PRIVATE_KEYS_DIR")
IDENTIFIERS = ("project", "scheme", "bundle_id", "team_id", "provisioning_profile")


def not_configured(context: Context) -> List[str]:
    return [f"[ios] {name}" for name in IDENTIFIERS if not getattr(context.config.ios, name)] + \
        [name for name in KEYS if not context.environment.get(name)]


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


def _steps(context: Context, build: str, upload: bool) -> List[List[str]]:
    ios = context.config.ios
    altool = ["-f", f"{build}/export/{ios.scheme}.ipa", "-t", "ios",
              "--apiKey", context.environment["APP_STORE_KEY_ID"],
              "--apiIssuer", context.environment["APP_STORE_ISSUER_ID"]]
    number = version.version_code(version.current(context))
    steps = [
        ["swift", "test", "--package-path", ios.directory],
        ["xcodebuild", "archive", "-project", ios.project, "-scheme", ios.scheme, "-destination",
         "generic/platform=iOS", "-archivePath", f"{build}/app.xcarchive", "CODE_SIGN_STYLE=Manual",
         f"DEVELOPMENT_TEAM={ios.team_id}", f"PROVISIONING_PROFILE_SPECIFIER={ios.provisioning_profile}",
         "CODE_SIGN_IDENTITY=Apple Distribution", f"CURRENT_PROJECT_VERSION={number}"],
        ["xcodebuild", "-exportArchive", "-archivePath", f"{build}/app.xcarchive", "-exportPath", f"{build}/export",
         "-exportOptionsPlist", f"{build}/ExportOptions.plist"],
        ["xcrun", "altool", "--validate-app", *altool],
        ["xcrun", "altool", "--upload-app", *altool],
    ]
    return steps if upload else steps[:-1]


def _passed(context: Context, step: List[str]) -> bool:
    return context.runner.run(Command(step, context.root)).code == 0


def _build(context: Context, upload: bool) -> bool:
    ios = context.config.ios
    build = f"{context.root}/{ios.directory}/build/release"
    context.files.remove_tree(build)
    context.files.write_text(f"{build}/ExportOptions.plist",
                             export_options(ios.team_id, ios.bundle_id, ios.provisioning_profile))
    steps = _steps(context, build, upload)
    return next(filterfalse(partial(_passed, context), steps), None) is None  # stops at the first failure


def _tagged(context: Context, upload: bool) -> int:
    return tag.run(context, ["ios", version.current(context)]) if upload else 0


def _build_and_tag(context: Context, upload: bool) -> int:
    return _tagged(context, upload) if _build(context, upload) else 1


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

"""ONE VERSION FOR BOTH STORES. The version file is the truth: Android's build file reads it, the Xcode project cannot, so
its MARKETING_VERSION / CURRENT_PROJECT_VERSION are written here.

  version --check              both platforms carry the version file's version (exit 1 otherwise)
  version --show               what the file says
  version --sync               write it into the Xcode project
  version 1.2.0 [--here]       bump, sync, commit -- on release/mobile-1.2.0, or with --here on HEAD (the release lane)

The build number is major*10000 + minor*100 + patch."""
from __future__ import annotations

import re
from typing import Callable, Dict, List, Sequence, Tuple

from mobile_tools.context import Context
from mobile_tools.system import Command, Finished, Stream, text_of

VALID = re.compile(r"\d+(\.\d+){0,2}")


def version_code(version: str) -> int:
    major, minor, patch = (int(part) for part in (version.split(".") + ["0", "0"])[:3])
    return major * 10000 + minor * 100 + patch


def current(context: Context) -> str:
    return text_of(context.files, f"{context.root}/{context.config.product.version_file}").strip()


def _project_file(context: Context) -> str:
    return f"{context.root}/{context.config.ios.project}/project.pbxproj"


def ios_problems(project: str, text: str, expected: str) -> List[str]:
    found = re.findall(r"MARKETING_VERSION = ([^;]+);", text)
    if not found:
        return [f"{project or 'the Xcode project'} carries no MARKETING_VERSION"]
    return [f"{project} says MARKETING_VERSION {other}, expected {expected}"
            for other in sorted(set(found) - {expected})]


def _ios_problems(context: Context, expected: str) -> List[str]:
    return ios_problems(context.config.ios.project, text_of(context.files, _project_file(context)), expected)


def android_problems(path: str, build: str, sources: Sequence[str], name: str) -> List[str]:
    if re.search(r'versionName\s*=\s*"', build):
        return [f"{path} hard-codes versionName instead of reading {name}"]
    return [] if any(name in text for text in (build, *sources)) else [f"{path} does not read {name}"]


def _android_problems(context: Context) -> List[str]:
    android = context.config.android
    name = context.config.product.version_file.rsplit("/", 1)[-1]
    texts = [text_of(context.files, f"{context.root}/{android.directory}/{file}")
             for file in (android.build_file, *android.version_sources)]
    return android_problems(f"{android.directory}/{android.build_file}", texts[0], texts[1:], name)


def problems(context: Context) -> List[str]:
    expected = current(context)
    if not VALID.fullmatch(expected):
        return [f"{context.config.product.version_file} holds no dotted numeric version: '{expected}'"]
    return _ios_problems(context, expected) + _android_problems(context)


def synced(project: str, version: str) -> str:
    text = re.sub(r"MARKETING_VERSION = [^;]+;", f"MARKETING_VERSION = {version};", project)
    return re.sub(r"CURRENT_PROJECT_VERSION = [^;]+;", f"CURRENT_PROJECT_VERSION = {version_code(version)};", text)


def sync(context: Context, version: str) -> None:
    path = _project_file(context)
    context.files.write_text(path, synced(context.files.read_bytes(path).decode(), version))


def _git(context: Context, *words: str) -> Finished:
    return context.runner.run(Command(["git", *words], context.root, Stream.CAPTURED))


def refusal(version: str, previous: str, dirty: str) -> str:
    """Why `version` may not be cut over `previous` on this tree ("" when it may)."""
    if not VALID.fullmatch(version):
        return f"'{version}' is not a dotted numeric version"
    if version_code(version) <= version_code(previous):
        return f"{version} is not newer than the current {previous}"
    return "the working tree is dirty; commit or stash first" if dirty.strip() else ""


def steps(version: str, branch: str, version_file: str, project: str) -> List[Tuple[str, ...]]:
    """The git commands of a cut; `branch` "" commits on HEAD (the release lane, which pushes it itself)."""
    checkout: List[Tuple[str, ...]] = [("checkout", "-q", "-b", branch)] if branch else []
    return [*checkout, ("add", version_file, f"{project}/project.pbxproj"),
            ("commit", "-q", "-m", f"Release mobile {version}")]


def _commit(context: Context, version: str, branch: str) -> int:
    version_file = context.config.product.version_file
    context.files.write_text(f"{context.root}/{version_file}", version + "\n")
    sync(context, version)
    commands = steps(version, branch, version_file, context.config.ios.project)
    done = map(lambda words: _git(context, *words), commands)  # lazy: stops at the first failure
    failed = next(filter(lambda finished: finished.code != 0, done), None)
    print(failed.output if failed else f"committed mobile {version}\n", end="")
    return 1 if failed else 0


def _said(line: str, code: int) -> int:
    print(line.rstrip("\n"))
    return code


def _cut(context: Context, arguments: Sequence[str]) -> int:
    version = arguments[0]
    reason = refusal(version, current(context), _git(context, "status", "--porcelain").output)
    if reason:
        return _said(f"version: {reason}", 1)
    return _commit(context, version, "" if "--here" in arguments[1:] else f"release/mobile-{version}")


def verdict(found: Sequence[str], version: str) -> Tuple[str, int]:
    errors = "".join(f"::error::{problem}\n" for problem in found)
    return (errors or f"both platforms on {version}", 1 if found else 0)


def _check(context: Context, arguments: Sequence[str]) -> int:
    return _said(*verdict(problems(context), current(context)))


def _show(context: Context, arguments: Sequence[str]) -> int:
    version = current(context)
    return _said(f"{version} (build {version_code(version)})", 0)


def _sync(context: Context, arguments: Sequence[str]) -> int:
    sync(context, current(context))
    return 0


ACTIONS: Dict[str, Callable[[Context, Sequence[str]], int]] = {"--check": _check, "--show": _show, "--sync": _sync}


def run(context: Context, arguments: Sequence[str]) -> int:
    words = list(arguments) or ["--show"]
    return ACTIONS.get(words[0], _cut)(context, words)

"""compile-check [--app-only | --spm-only | --linux-only]: compile the iOS code the ways CI does and `swift test` on a Mac
does not -- the app target with its UI tests (`xcodebuild build-for-testing`), the SwiftPM package with its test targets,
and, when the product names a linux_image, the package on Linux. Fails on a compile error, on any concurrency WARNING,
and when the Xcode project and Package.swift name different iOS floors. A missing toolchain is said, never silent. A
failed build's whole log stays in <ios>/.build/compile-check-<build>.log."""
from __future__ import annotations

import re
from dataclasses import dataclass
from functools import partial
from typing import Callable, List, Optional, Sequence

from mobile_tools.context import Context
from mobile_tools.system import Command, Finished, Stream, text_of

CONCURRENCY = re.compile(r"^/[^ ]+:\d+:\d+: (warning|error): .*([Ss]endable|isolat|[Mm]ain actor|global actor|"
                         r"concurren|data race|preconcurrency|sending ).*$", re.MULTILINE)
COLOURS = re.compile(r"\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b]*\x1b\\")
MODES = ("all", "--app-only", "--spm-only", "--linux-only")
LINUX_BUILD = ("mkdir -p /src && tar -xf - -C /src --strip-components=1 && exec swift build --build-tests "
               "--package-path /src --scratch-path /scratch")


@dataclass(frozen=True)
class Judged:
    said: str
    passed: bool


def _no_sources() -> Optional[bytes]:
    return b""


@dataclass(frozen=True)
class Build:
    name: str
    probe: Sequence[str]
    argv: Sequence[str]
    sources: Callable[[], Optional[bytes]] = _no_sources  # its standard input; None: could not be made


def target_problem(project: str, package: str) -> str:
    """"" when every configuration and the package name one iOS floor."""
    targets = sorted(set(re.findall(r"IPHONEOS_DEPLOYMENT_TARGET = ([0-9.]+);", project)))
    floors = [f"{major}.0" for major in re.findall(r"\.iOS\(\.v(\d+)\)", package)]
    if floors and targets == floors:
        return ""
    return f"iOS deployment targets disagree: project says {targets or 'nothing'}, Package.swift {floors or 'nothing'}"


def diagnostics(log: str) -> List[str]:
    """Each concurrency diagnostic once, without its colours."""
    return sorted({found.group(0) for found in CONCURRENCY.finditer(COLOURS.sub("", log))})


def judged(name: str, done: Finished) -> Judged:
    """What one build's exit code and log say: it passes on exit 0 with no concurrency diagnostic."""
    found = diagnostics(done.output)
    errors = [line for line in done.output.splitlines() if "error:" in line or "BUILD FAILED" in line]
    shown = found if done.code == 0 else errors + found
    passed = done.code == 0 and not found
    said = [*shown[:40], f"{name}: {'compiles' if passed else 'FAILED'}"]
    return Judged("".join(f"{line}\n" for line in said), passed)


def _skipped(build: Build) -> bool:
    print(f"! {build.probe[0]} unavailable -- SKIPPED the {build.name} build")
    return True


def _log_path(context: Context, build: Build) -> str:
    return f"{context.root}/{context.config.ios.directory}/.build/compile-check-{build.name.replace(' ', '-')}.log"


def _keep_log(context: Context, build: Build, output: str) -> None:
    context.files.write_text(_log_path(context, build), output)
    print(f"full log: {_log_path(context, build)}")


def _compiled(context: Context, build: Build) -> bool:
    print(f"building the {build.name}", flush=True)
    sources = build.sources()
    if sources is None:
        print(f"{build.name}: FAILED, its sources could not be packed")
        return False
    done = context.runner.run(Command(build.argv, context.root, Stream.CAPTURED, input=sources))
    outcome = judged(build.name, done)
    print(outcome.said, end="")
    if not outcome.passed:
        _keep_log(context, build, done.output)
    return outcome.passed


def _built(context: Context, build: Build) -> bool:
    if context.runner.run(Command(build.probe, context.root, Stream.CAPTURED)).code != 0:
        return _skipped(build)
    return _compiled(context, build)


def _app(context: Context) -> Build:
    ios = context.config.ios
    return Build("app target", ["xcodebuild", "-version"], [
        "xcodebuild", "build-for-testing", "-project", ios.project, "-scheme", ios.scheme, "-destination",
        "generic/platform=iOS Simulator", "-derivedDataPath", f"{ios.directory}/.build/compile-check-derived-data",
        "CODE_SIGNING_ALLOWED=NO"])


def _package(context: Context) -> Build:
    directory = context.config.ios.directory
    return Build("Mac package", ["swift", "--version"], ["swift", "build", "--build-tests", "--package-path", directory])


def _linux_sources(context: Context) -> Optional[bytes]:
    """A tar of the tracked and untracked (never ignored) sources: unpacked in the container, not mounted."""
    listed = context.runner.run(Command(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--",
                                         context.config.ios.directory], context.root, Stream.ANSWER))
    archive = f"{context.root}/{context.config.ios.directory}/.build/linux-sources.tar"
    context.files.write_text(f"{archive}.list", listed.output)
    packed = context.runner.run(Command(["tar", "--no-xattrs", "--null", "-T", f"{archive}.list", "-cf", archive],
                                        context.root, environment={"COPYFILE_DISABLE": "1"}))
    return context.files.read_bytes(archive) if listed.code == 0 and packed.code == 0 else None


def _linux(context: Context) -> Build:
    image = context.config.ios.linux_image
    volume = context.config.ios.linux_volume or \
        f"{image.replace(':', '-').replace('/', '-')}-{context.root.rsplit('/', 1)[-1]}-build"
    return Build("Linux package", ["docker", "info"],
                 ["docker", "run", "--rm", "-i", "-v", f"{volume}:/scratch", image, "sh", "-c", LINUX_BUILD],
                 partial(_linux_sources, context))


def _builds(context: Context, mode: str) -> List[Build]:
    linux = bool(context.config.ios.linux_image) and mode in ("all", "--linux-only")
    return ([_app(context)] if mode in ("all", "--app-only") else []) + \
        ([_package(context)] if mode in ("all", "--spm-only") else []) + ([_linux(context)] if linux else [])


def verdict(problem: str, results: Sequence[bool]) -> int:
    return 1 if problem or not all(results) else 0


def _targets(context: Context) -> str:
    ios = context.config.ios
    problem = target_problem(text_of(context.files, f"{context.root}/{ios.project}/project.pbxproj"),
                             text_of(context.files, f"{context.root}/{ios.directory}/Package.swift"))
    print(problem or "one iOS deployment target in the project and the package")
    return problem


def _check(context: Context, mode: str) -> int:
    problem = _targets(context)
    return verdict(problem, list(map(partial(_built, context), _builds(context, mode))))


def _usage() -> int:
    print("usage: compile-check [--app-only | --spm-only | --linux-only]")
    return 2


def run(context: Context, arguments: Sequence[str]) -> int:
    mode = arguments[0] if arguments else "all"
    return _check(context, mode) if mode in MODES else _usage()

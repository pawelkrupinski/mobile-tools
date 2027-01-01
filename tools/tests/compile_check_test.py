from __future__ import annotations

import contextlib
import io
import os
import subprocess
import tempfile
import unittest
from typing import List, Sequence, Tuple

from fakes import FakeFiles, FakeRunner, context
from mobile_tools import compile_check
from mobile_tools.config import parse
from mobile_tools.context import Context
from mobile_tools.live import SystemFiles, SystemRunner
from mobile_tools.system import Command, Finished

TOML = '[ios]\nproject = "ios/A.xcodeproj"\nscheme = "A"\n'


def tree(package: str = "platforms: [.iOS(.v18)]") -> FakeFiles:
    return FakeFiles({"/repo/ios/A.xcodeproj/project.pbxproj": "IPHONEOS_DEPLOYMENT_TARGET = 18.0;\n",
                      "/repo/ios/Package.swift": package})


class CompileCheckTest(unittest.TestCase):
    def test_passes_when_targets_agree_and_builds_are_clean(self) -> None:
        runner = FakeRunner()
        self.assertEqual(0, compile_check.run(context(TOML, tree(), runner), []))
        self.assertTrue(any("build-for-testing -project ios/A.xcodeproj -scheme A" in said for said in runner.said()))
        self.assertFalse(any(said.startswith("docker") for said in runner.said()))

    def test_disagreeing_deployment_targets_fail(self) -> None:
        self.assertEqual(1, compile_check.run(context(TOML, tree("[.iOS(.v17)]")), []))

    def test_a_concurrency_warning_fails_a_green_build(self) -> None:
        warning = "/repo/ios/A.swift:3:5: warning: capture of non-sendable type\n"
        runner = FakeRunner({"swift build": Finished(0, warning)})
        self.assertEqual(1, compile_check.run(context(TOML, tree(), runner), ["--spm-only"]))

    def test_a_failed_build_fails(self) -> None:
        runner = FakeRunner({"build-for-testing": Finished(65, "error: nope\n")})
        self.assertEqual(1, compile_check.run(context(TOML, tree(), runner), ["--app-only"]))


LINUX = TOML + 'linux_image = "swift:6.2"\n'
RACE = "/w/ios/Foo.swift:12:5: warning: capture of 'self' with non-Sendable type 'Foo' in a '@Sendable' closure"


def checked(toml: str, files: FakeFiles, runner: FakeRunner, *arguments: str) -> Tuple[int, str]:
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = compile_check.run(context(toml, files, runner), arguments)
    return code, out.getvalue()


class VerdictTest(unittest.TestCase):
    def test_a_clean_build_leaves_no_log(self) -> None:
        files = tree()
        before = set(files.contents)
        self.assertEqual(0, checked(TOML, files, FakeRunner(), "--app-only")[0])
        self.assertEqual(before, set(files.contents))

    def test_a_failed_build_shows_its_errors_and_keeps_its_whole_log(self) -> None:
        files = tree()
        runner = FakeRunner({"build-for-testing": Finished(65, "compiling\nFoo.swift:1: error: no such thing\n")})
        code, said = checked(TOML, files, runner, "--app-only")
        log = "/repo/ios/.build/compile-check-app-target.log"
        self.assertEqual((1, b"compiling\nFoo.swift:1: error: no such thing\n"), (code, files.contents[log]))
        self.assertIn("Foo.swift:1: error: no such thing\n", said)
        self.assertNotIn("compiling\n", said)
        self.assertIn(f"full log: {log}\n", said)

    def test_a_coloured_repeated_diagnostic_is_shown_once_and_plain(self) -> None:
        for mode, build in (("--app-only", "build-for-testing"), ("--spm-only", "swift build"), ("--linux-only", "docker run")):
            runner = FakeRunner({build: Finished(0, f"\x1b[1;33m{RACE}\x1b[0m\n{RACE}\n")})
            with self.subTest(mode):
                code, said = checked(LINUX, SourcesPacked(tree()), runner, mode)
                self.assertEqual((1, 1), (code, said.count(RACE + "\n")), said)

    def test_any_other_warning_passes(self) -> None:
        runner = FakeRunner({"build-for-testing": Finished(0, "/w/ios/Foo.swift:3:9: warning: 'foo()' is deprecated\n")})
        self.assertEqual(0, checked(TOML, tree(), runner, "--app-only")[0])

    def test_a_missing_toolchain_is_said_and_skipped(self) -> None:
        for mode, probe, name in (("--app-only", "xcodebuild -version", "xcodebuild"), ("--spm-only", "swift --version", "swift"),
                                  ("--linux-only", "docker info", "docker")):
            runner = FakeRunner({probe: Finished(127)})
            with self.subTest(mode):
                code, said = checked(LINUX, SourcesPacked(tree()), runner, mode)
                self.assertEqual(0, code)
                self.assertIn(f"{name} unavailable -- SKIPPED", said)
                self.assertEqual([probe], runner.said())

    def test_an_unknown_mode_is_a_usage_error_and_builds_nothing(self) -> None:
        runner = FakeRunner()
        self.assertEqual((2, []), (checked(TOML, tree(), runner, "--wat")[0], runner.said()))


class TargetTest(unittest.TestCase):
    def test_every_configuration_and_the_package_name_one_floor(self) -> None:
        def project(*floors: str) -> str:
            return "".join(f"\t\tIPHONEOS_DEPLOYMENT_TARGET = {floor};\n" for floor in floors)

        package = ".macOS(.v15),\n.iOS(.v18),\n"
        self.assertEqual("", compile_check.target_problem(project("18.0", "18.0"), package))
        behind = compile_check.target_problem(project("18.0", "16.0", "18.0"), package)
        self.assertIn("project says ['16.0', '18.0'], Package.swift ['18.0']", behind)
        self.assertIn("Package.swift ['16.0']", compile_check.target_problem(project("18.0"), ".iOS(.v16)"))
        self.assertIn("project says nothing, Package.swift nothing", compile_check.target_problem("", ""))

    def test_the_builds_still_run_when_the_floors_disagree(self) -> None:
        runner = FakeRunner()
        self.assertEqual(1, checked(TOML, tree("// nothing"), runner, "--spm-only")[0])
        self.assertIn("swift build --build-tests --package-path ios", runner.said())


class SourcesPacked(FakeFiles):
    """`tar` ran: its archive is there."""

    def __init__(self, files: FakeFiles) -> None:
        super().__init__()
        self.contents = {**files.contents, "/repo/ios/.build/linux-sources.tar": b"sources"}


class LinuxTest(unittest.TestCase):
    def test_the_sources_are_its_input_and_the_configured_volume_its_build_directory(self) -> None:
        for extra, volume in (("", "swift-6.2-repo-build"), ('linux_volume = "app-linux"\n', "app-linux")):
            runner = FakeRunner()
            self.assertEqual(0, checked(LINUX + extra, SourcesPacked(tree()), runner, "--linux-only")[0])
            build = next(command for command in runner.commands if command.argv[:2] == ["docker", "run"])
            self.assertEqual((b"sources", ["docker", "run", "--rm", "-i", "-v", f"{volume}:/scratch", "swift:6.2"]),
                             (build.input, list(build.argv[:7])))

    def test_sources_that_cannot_be_packed_fail_without_a_build(self) -> None:
        for step in ("git ls-files", "tar"):
            runner = FakeRunner({step: Finished(2)})
            with self.subTest(step):
                self.assertEqual(1, checked(LINUX, SourcesPacked(tree()), runner, "--linux-only")[0])
                self.assertFalse(any(said.startswith("docker run") for said in runner.said()))

    def test_the_archive_holds_tracked_and_new_sources_never_ignored_ones(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            files = SystemFiles()
            for name in ("ios/Package.swift", "ios/New.swift", "ios/.build/out.o", "other/x"):
                files.write_text(f"{root}/{name}", "")
            files.write_text(f"{root}/.gitignore", ".build/\n")
            for words in (["init", "-q"], ["add", ".gitignore", "ios/Package.swift"]):
                subprocess.run(["git", "-C", root, *words], check=True)
            docker = Docker()
            product = Context(parse(LINUX), files, docker, dict(os.environ), root, root)
            with contextlib.redirect_stdout(io.StringIO()):
                compile_check.run(product, ["--linux-only"])
            self.assertEqual(["ios/New.swift", "ios/Package.swift"], docker.received)


class Docker(SystemRunner):
    """The real runner, except that docker only notes the names in the archive it is given."""

    def __init__(self) -> None:
        self.received: Sequence[str] = ()

    def run(self, command: Command) -> Finished:
        if command.argv[0] != "docker":
            return super().run(command)
        if command.input:
            listed = subprocess.run(["tar", "-tf", "-"], input=command.input, capture_output=True, check=True)
            names: List[str] = listed.stdout.decode().splitlines()
            self.received = sorted(names)
        return Finished(0)

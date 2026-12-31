from __future__ import annotations

import unittest

from fakes import FakeFiles, FakeRunner, context
from mobile_tools import compile_check
from mobile_tools.system import Finished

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

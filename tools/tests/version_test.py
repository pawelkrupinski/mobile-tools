from __future__ import annotations

import unittest

from fakes import FakeFiles, FakeRunner, context
from mobile_tools import version
from mobile_tools.system import Finished

PROJECT = "/repo/ios/App.xcodeproj/project.pbxproj"
BUILD = "/repo/android/app/build.gradle.kts"


def files(ios: str = "1.2.0", gradle: str = 'rootDir.resolve("../mobile-version.txt")') -> FakeFiles:
    return FakeFiles({"/repo/mobile-version.txt": "1.2.0\n", BUILD: gradle,
                      PROJECT: f"MARKETING_VERSION = {ios};\nCURRENT_PROJECT_VERSION = 1;\n"})


TOML = '[ios]\nproject = "ios/App.xcodeproj"\n'


class VersionTest(unittest.TestCase):
    def test_code(self) -> None:
        self.assertEqual((10000, 10402), (version.version_code("1.0"), version.version_code("1.4.2")))

    def test_agreement_passes(self) -> None:
        self.assertEqual([], version.problems(context(TOML, files())))

    def test_a_drifted_project_is_named(self) -> None:
        self.assertIn("MARKETING_VERSION 1.1.0", version.problems(context(TOML, files(ios="1.1.0")))[0])

    def test_a_version_file_named_by_an_applied_script_counts(self) -> None:
        tree = files(gradle='versionName = mobileVersion')
        tree.write_text("/repo/android/app/shared.gradle.kts", '"../mobile-version.txt"')
        toml = TOML + '[android]\nversion_sources = ["app/shared.gradle.kts"]\n'
        self.assertEqual([], version.problems(context(toml, tree)))

    def test_a_literal_beside_the_applied_script_is_still_refused(self) -> None:
        tree = files(gradle='versionName = "0.1.0"')
        tree.write_text("/repo/android/app/shared.gradle.kts", '"../mobile-version.txt"')
        toml = TOML + '[android]\nversion_sources = ["app/shared.gradle.kts"]\n'
        self.assertIn("hard-codes versionName", version.problems(context(toml, tree))[0])

    def test_a_hard_coded_android_version_is_refused(self) -> None:
        found = version.problems(context(TOML, files(gradle='versionName = "0.1.0"')))
        self.assertIn("hard-codes versionName", found[0])

    def test_a_platform_that_is_not_there_yet_is_a_problem_not_a_pass(self) -> None:
        found = version.problems(context(TOML, FakeFiles({"/repo/mobile-version.txt": "1.2.0\n"})))
        self.assertEqual(2, len(found))

    def test_cut_writes_both_and_commits_here(self) -> None:
        tree, runner = files(), FakeRunner()
        self.assertEqual(0, version.run(context(TOML, tree, runner), ["1.3.0", "--here"]))
        self.assertEqual("1.3.0\n", tree.read_bytes("/repo/mobile-version.txt").decode())
        self.assertIn("MARKETING_VERSION = 1.3.0;\nCURRENT_PROJECT_VERSION = 10300;", tree.read_bytes(PROJECT).decode())
        self.assertFalse(any("checkout" in said for said in runner.said()))
        self.assertTrue(any(said.startswith("git commit") for said in runner.said()))

    def test_cut_refuses_to_go_backwards_and_a_dirty_tree(self) -> None:
        self.assertEqual(1, version.run(context(TOML, files()), ["1.0.0"]))
        dirty = FakeRunner({"status --porcelain": Finished(0, " M x\n")})
        self.assertEqual(1, version.run(context(TOML, files(), dirty), ["1.3.0"]))

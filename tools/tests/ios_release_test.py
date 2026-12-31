from __future__ import annotations

import unittest
from typing import Dict, List

from fakes import FakeFiles, FakeRunner, context
from mobile_tools import ios_release
from mobile_tools.context import NOT_CONFIGURED
from mobile_tools.system import Command, Finished

TOML = """[ios]
project = "ios/A.xcodeproj"
scheme = "A"
bundle_id = "io.a"
team_id = "TEAM"
provisioning_profile = "A Store"
minimum_sdk = "18.0"
key_prefix = "A_"
"""
KEYS = {"A_APP_STORE_KEY_ID": "K", "A_APP_STORE_ISSUER_ID": "I", "A_APP_STORE_KEY_P8": "p8 text", "PATH": "/brew"}


def tree() -> FakeFiles:
    return FakeFiles({"/repo/mobile-version.txt": "1.0.0\n"})


class IosReleaseTest(unittest.TestCase):
    def test_without_identifiers_or_keys_it_is_not_configured_and_runs_nothing(self) -> None:
        for ran in (context(environment=KEYS), context(TOML)):
            self.assertEqual(NOT_CONFIGURED, ios_release.run(ran, []))

    def test_uploads_and_tags(self) -> None:
        runner = FakeRunner({"show-sdk-version": Finished(0, "18.2\n")})
        self.assertEqual(0, ios_release.run(context(TOML, tree(), runner, KEYS), []))
        said = " | ".join(runner.said())
        self.assertIn("-exportArchive", said)
        self.assertIn("--upload-app", said)
        self.assertIn("git tag --no-sign -f mobile-ios-1.0.0 HEAD", said)

    def test_no_upload_stops_after_validation(self) -> None:
        runner = FakeRunner({"show-sdk-version": Finished(0, "18.2\n")})
        ios_release.run(context(TOML, tree(), runner, KEYS), ["--no-upload"])
        self.assertFalse(any("upload-app" in said or "git tag" in said for said in runner.said()))

    def test_an_old_sdk_a_dirty_tree_or_red_tests_stop_before_the_archive(self) -> None:
        for answers in ({"show-sdk-version": Finished(0, "17.0\n")},
                        {"show-sdk-version": Finished(0, "18.2\n"), "status --porcelain": Finished(0, " M x\n")},
                        {"show-sdk-version": Finished(0, "18.2\n"), "swift test": Finished(1)}):
            runner = FakeRunner(answers)
            self.assertEqual(1, ios_release.run(context(TOML, tree(), runner, KEYS), []))
            self.assertFalse(any("archive" in said for said in runner.said()))

    def test_altools_answer_is_kept_where_the_lane_reads_the_build_id(self) -> None:
        files = tree()
        runner = FakeRunner({"show-sdk-version": Finished(0, "18.2\n"), "--upload-app": Finished(0, "Delivery UUID: u\n")})
        ios_release.run(context(TOML, files, runner, KEYS), [])
        self.assertEqual(b"Delivery UUID: u\n", files.read_bytes("/repo/ios/build/release/upload.log"))

    def test_the_key_is_a_file_only_while_it_runs_and_only_altool_is_told_where(self) -> None:
        files = tree()
        seen: List[Dict[str, bytes]] = []

        class Watching(FakeRunner):
            def run(self, command: Command) -> Finished:
                seen.append({name: text for name, text in files.contents.items() if name.endswith(".p8")})
                return super().run(command)

        runner = Watching({"show-sdk-version": Finished(0, "18.2\n"), "--validate-app": Finished(1)})
        self.assertEqual(1, ios_release.run(context(TOML, files, runner, KEYS), []))
        self.assertIn({"/private/mobile-tools-1/AuthKey_K.p8": b"p8 text"}, seen)
        self.assertFalse([name for name in files.contents if name.endswith(".p8")])
        told = [" ".join(command.argv[:3]) for command in runner.commands if "API_PRIVATE_KEYS_DIR" in command.environment]
        self.assertEqual(["xcrun altool --validate-app"], told)
        self.assertFalse(any("p8 text" in said for said in runner.said()))

    def test_the_export_packs_with_the_systems_rsync(self) -> None:
        runner = FakeRunner({"show-sdk-version": Finished(0, "18.2\n")})
        ios_release.run(context(TOML, tree(), runner, KEYS), ["--no-upload"])
        export = next(command for command in runner.commands if "-exportArchive" in command.argv)
        self.assertEqual("/usr/bin:/brew", export.environment["PATH"])

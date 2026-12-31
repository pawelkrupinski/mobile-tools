from __future__ import annotations

import unittest

from fakes import FakeFiles, FakeRunner, context
from mobile_tools import devtest_shuffled, seeded_order, swift_shuffled
from mobile_tools.system import Finished


class SeededOrderTest(unittest.TestCase):
    def test_cksum_is_the_posix_one(self) -> None:
        self.assertEqual(1219131554, seeded_order.posix_cksum(b"abc"))

    def test_a_seed_names_one_order(self) -> None:
        self.assertEqual(["CreateTest", "LoginTest"], seeded_order.seeded_order("42", ["LoginTest", "", "CreateTest"]))

    def test_failures_are_listed_for_the_caller(self) -> None:
        files = FakeFiles()
        ran = context(files=files, environment={"ORDER_FAILED_FILE": "/failed"})
        self.assertEqual(1, seeded_order.report(ran, seeded_order.Outcome("leg", "7", 2, ["b"])))
        self.assertEqual(b"b\n", files.read_bytes("/failed"))


class SwiftTest(unittest.TestCase):
    def ran(self, executed: str) -> FakeRunner:
        return FakeRunner({"test list": Finished(0, "M.C/testA\n"), "--filter": Finished(0, executed)})

    def test_one_case_run_alone_passes(self) -> None:
        runner = self.ran("Executed 1 test, with 0 failures")
        self.assertEqual(0, swift_shuffled.run(context(runner=runner), ["1"]))
        self.assertIn("--filter ^M\\.C/testA$", runner.said()[-1])

    def test_a_filter_that_matched_nothing_fails(self) -> None:
        self.assertEqual(1, swift_shuffled.run(context(runner=self.ran("No matching test cases were run")), ["1"]))


class DevtestShuffledTest(unittest.TestCase):
    def test_each_class_alone_and_a_failing_report_kept(self) -> None:
        sources = "/repo/android/app/src/androidTest/java/x"
        report = "/repo/android/app/build/reports/androidTests/connected/index.html"
        files = FakeFiles({f"{sources}/ATest.kt": "@Test", f"{sources}/BTest.kt": "@Test", f"{sources}/Fake.kt": "",
                           report: "r", "/sdk/platform-tools/adb": ""})
        runner = FakeRunner({"class=x.BTest": Finished(1)})
        self.assertEqual(1, devtest_shuffled.run(context(files=files, runner=runner, environment={"ANDROID_HOME": "/sdk"}), ["3"]))
        self.assertEqual(2, sum("gradlew" in said for said in runner.said()))
        self.assertTrue(files.is_file("/repo/android/app/build/order-independence/x.BTest/reports/index.html"))

    def test_no_classes_is_a_failure(self) -> None:
        self.assertEqual(1, devtest_shuffled.run(context(), ["3"]))

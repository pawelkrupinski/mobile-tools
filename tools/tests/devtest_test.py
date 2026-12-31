from __future__ import annotations

import unittest

from fakes import FakeFiles, FakeRunner, context
from mobile_tools import devtest
from mobile_tools.system import Finished

TOML = '[android]\ndebug_flag = "-PdebugSuffix"\n'
SDK = {"ANDROID_HOME": "/sdk"}


def tree() -> FakeFiles:
    return FakeFiles({"/sdk/platform-tools/adb": ""})


class DevtestTest(unittest.TestCase):
    def test_writes_local_properties_and_runs_one_class(self) -> None:
        files, runner = tree(), FakeRunner()
        self.assertEqual(0, devtest.run(context(TOML, files, runner, SDK), ["a.BTest"]))
        self.assertEqual(b"sdk.dir=/sdk\n", files.read_bytes("/repo/android/local.properties"))
        self.assertEqual("./gradlew :app:connectedDebugAndroidTest -PdebugSuffix "
                         "-Pandroid.testInstrumentationRunnerArguments.class=a.BTest", runner.said()[-1])

    def test_no_device_stops_before_gradle(self) -> None:
        runner = FakeRunner({"get-state": Finished(1)})
        self.assertEqual(1, devtest.run(context(TOML, tree(), runner, SDK), []))
        self.assertEqual(1, len(runner.said()))

    def test_no_sdk(self) -> None:
        self.assertEqual(1, devtest.run(context(TOML, environment=SDK), []))

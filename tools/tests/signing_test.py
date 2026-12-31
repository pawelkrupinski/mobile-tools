from __future__ import annotations

import unittest

from fakes import FakeRunner, context
from mobile_tools import signing
from mobile_tools.context import NOT_CONFIGURED
from mobile_tools.system import Finished

TOML = '[android]\nsigning_variables = ["A_FILE", "A_PASSWORD"]\n'


class SigningTest(unittest.TestCase):
    def test_a_missing_variable_runs_nothing(self) -> None:
        runner = FakeRunner()
        ran = signing.run(context(TOML, runner=runner, environment={"A_FILE": "/k"}), ["./gradlew", "x"])
        self.assertEqual((NOT_CONFIGURED, []), (ran, runner.said()))

    def test_no_variables_listed_is_not_configured(self) -> None:
        self.assertEqual(NOT_CONFIGURED, signing.run(context(), ["./gradlew"]))

    def test_runs_in_the_android_directory_with_the_command_exit(self) -> None:
        runner = FakeRunner({"gradlew": Finished(7)})
        environment = {"A_FILE": "/k", "A_PASSWORD": "p"}
        self.assertEqual(7, signing.run(context(TOML, runner=runner, environment=environment), ["./gradlew", "x"]))
        self.assertEqual("/repo/android", runner.commands[0].directory)

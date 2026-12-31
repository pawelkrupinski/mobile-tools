from __future__ import annotations

import unittest

from fakes import FakeRunner, context
from mobile_tools import tag
from mobile_tools.system import Finished


class TagTest(unittest.TestCase):
    def test_tags_unsigned_and_pushes_the_tag_alone(self) -> None:
        runner = FakeRunner()
        self.assertEqual(0, tag.run(context(runner=runner), ["ios", "1.2.0", "abc"]))
        self.assertEqual(["git tag --no-sign -f mobile-ios-1.2.0 abc", "git push -f origin mobile-ios-1.2.0"],
                         runner.said())

    def test_a_failed_tag_is_not_pushed_and_not_fatal(self) -> None:
        runner = FakeRunner({"git tag": Finished(1)})
        self.assertEqual(0, tag.run(context(runner=runner), ["android", "1.2.0"]))
        self.assertEqual(1, len(runner.said()))

    def test_bad_usage(self) -> None:
        self.assertEqual(2, tag.run(context(), ["windows", "1.0"]))

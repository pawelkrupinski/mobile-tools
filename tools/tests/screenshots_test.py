from __future__ import annotations

import struct
import unittest

from fakes import FakeFiles, FakeRunner, context
from mobile_tools import screenshots

TOML = """[ios]
project = "ios/A.xcodeproj"
scheme = "A"
screenshot_test = "ATests/StoreScreenshotTests"
screenshot_devices = ["iPhone 17 Pro Max"]
"""


def png(width: int, height: int) -> bytes:
    return b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">II", width, height)


class ScreenshotsTest(unittest.TestCase):
    def test_store_sizes(self) -> None:
        self.assertEqual("", screenshots.size_problem("ios", screenshots.png_size(png(1320, 2868))))
        self.assertIn("not an App Store size", screenshots.size_problem("ios", (100, 200)))
        self.assertEqual("", screenshots.size_problem("android", (1080, 2160)))
        self.assertIn("Google Play", screenshots.size_problem("android", (1080, 2400)))

    def test_a_run_that_shot_nothing_fails(self) -> None:
        self.assertEqual(1, screenshots.run(context(TOML, FakeFiles(), FakeRunner()), ["ios"]))

    def test_a_wrong_sized_shot_fails_and_a_right_one_passes(self) -> None:
        shot = "/repo/build/store-screenshots/ios/iPhone 17 Pro Max/a.png"
        for size, expected in (((1320, 2868), 0), ((10, 10), 1)):
            files = FakeFiles()

            class Exporting(FakeRunner):
                def start(self, command):  # type: ignore[no-untyped-def]
                    raise AssertionError("nothing is started")

            runner = Exporting()
            original = runner.run

            def shoot(command, size=size, files=files, original=original):  # type: ignore[no-untyped-def]
                if "xcresulttool" in command.argv:
                    files.contents[shot] = png(*size)
                return original(command)

            runner.run = shoot  # type: ignore[method-assign]
            self.assertEqual(expected, screenshots.run(context(TOML, files, runner), ["ios"]))

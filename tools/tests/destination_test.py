from __future__ import annotations

import contextlib
import io
import json
import unittest
from typing import Dict, List, Tuple

from fakes import FakeRunner, context
from mobile_tools import destination
from mobile_tools.system import Finished


def answer(devices: Dict[str, List[str]], toml: str = "") -> Tuple[int, str]:
    """`devices`: runtime -> names; each one's id is `<name>@<runtime>`."""
    listed = {f"com.apple.CoreSimulator.SimRuntime.{runtime}": [
        {"name": name, "udid": f"{name}@{runtime}", "isAvailable": True} for name in names]
        for runtime, names in devices.items()}
    said = io.StringIO()
    with contextlib.redirect_stdout(said):
        code = destination.run(context(toml, runner=FakeRunner({"list": Finished(0, json.dumps({"devices": listed}))})), [])
    return code, said.getvalue().strip()


class DestinationTest(unittest.TestCase):
    def test_the_named_phone_on_the_newest_ios_that_has_it(self) -> None:
        devices = {"iOS-26-2": ["iPad (A16)", "iPhone 17"], "iOS-26-10": ["iPhone 17 Pro Max", "iPhone 17"],
                   "iOS-27-1": ["iPhone Duo"], "visionOS-26-5": ["Apple Vision Pro"]}
        self.assertEqual((0, "platform=iOS Simulator,id=iPhone 17@iOS-26-10"), answer(devices))

    def test_a_product_names_its_own_phone(self) -> None:
        code, said = answer({"iOS-28-0": ["iPhone 17", "iPhone Air"]}, '[simulators]\ndevice = "iPhone Air"\n')
        self.assertEqual((0, "platform=iOS Simulator,id=iPhone Air@iOS-28-0"), (code, said))

    def test_without_it_the_newest_plain_numbered_phone_then_any(self) -> None:
        devices = {"iOS-28-0": ["iPhone 18 Pro", "iPhone 18", "iPhone Air"], "iOS-28-1": ["iPhone Duo"]}
        self.assertEqual((0, "platform=iOS Simulator,id=iPhone 18@iOS-28-0"), answer(devices))
        self.assertEqual((0, "platform=iOS Simulator,id=iPhone Duo@iOS-28-1"), answer({"iOS-28-1": ["iPhone Duo"]}))

    def test_no_phone_is_a_failure(self) -> None:
        self.assertEqual(1, answer({"visionOS-26-5": ["Apple Vision Pro"]})[0])

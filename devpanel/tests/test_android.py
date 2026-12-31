"""adb: serial picking, the unlock wait, and the movies deploy (ported from movies' test_devpanel.py)."""
from __future__ import annotations

import unittest
from pathlib import Path
from typing import Callable, Optional, Tuple, cast

from support import STAND_IN_ADB, Reply, ScriptedHost, adb, captured_output, context, press
import android
import host as host_module


def run_action(action: Callable[[host_module.Context], object], ctx: host_module.Context) -> Tuple[object, str]:
    return captured_output(lambda: action(ctx))


WIFI_PHONE = "192.168.2.137:33045 device\nadb-R5CTESTPHONE-6hSyIx._adb-tls-connect._tcp device"


class AndroidTest(unittest.TestCase):
    def ctx(self, reply: Reply, **env: str) -> host_module.Context:
        return context(ScriptedHost(reply), DEVPANEL_ADB=STAND_IN_ADB, **env)

    def serial(self, devices: str, **env: str) -> Tuple[Optional[str], str]:
        serial, out = run_action(lambda c: android.android_serial(c, STAND_IN_ADB), self.ctx(adb(devices), **env))
        return cast(Optional[str], serial), out

    def test_serial_single_device(self):
        self.assertEqual(self.serial("ONLY device")[0], "ONLY")

    def test_serial_first_of_several_with_a_warning(self):
        serial, out = self.serial("AAA device\nBBB device")
        self.assertEqual(serial, "AAA")
        self.assertIn("multiple devices", out)

    def test_serial_wifi_alias_is_not_a_second_device(self):
        serial, out = self.serial(WIFI_PHONE)
        self.assertEqual(serial, "192.168.2.137:33045")
        self.assertNotIn("multiple devices", out)

    def test_serial_falls_back_to_the_mdns_alias_when_it_is_the_only_transport(self):
        self.assertEqual(self.serial("adb-XYZ._adb-tls-connect._tcp device")[0],
                         "adb-XYZ._adb-tls-connect._tcp")

    def test_serial_honours_the_override(self):
        self.assertEqual(self.serial("AAA device", DEVPANEL_ANDROID_SERIAL="ZZZ")[0], "ZZZ")

    def test_serial_ignores_devices_that_are_not_ready(self):
        self.assertEqual(self.serial("AAA unauthorized usb:1-1\nBBB device")[0], "BBB")

    def test_device_state_reads_unauthorized(self):
        ctx = self.ctx(adb("SER unauthorized usb:1-1"))
        self.assertEqual(android.device_state(ctx, STAND_IN_ADB, None), "unauthorized")
        self.assertIsNone(android.device_state(ctx, STAND_IN_ADB, "OTHER"))

    def test_keyguard_flags(self):
        self.assertTrue(android.keyguard_showing("mDreamingLockscreen=true mKeyguardShowing=false"))
        self.assertFalse(android.keyguard_showing("mKeyguardShowing=false"))
        self.assertTrue(android.keyguard_showing("mKeyguardShowing=true"))
        self.assertFalse(android.keyguard_showing("no recognised flag"))

    def test_missing_adb_skips_the_wait(self):
        ctx = context(ScriptedHost(), DEVPANEL_ADB="/no/such/adb")
        _, out = run_action(lambda c: android.wait_for_unlock(c, c.repo_root / "android", None), ctx)
        self.assertIn("skipping unlock wait", out)

    def test_unauthorized_device_is_surfaced_then_proceeds(self):
        ctx = self.ctx(adb(["SER unauthorized usb:1-1", "SER device"]))
        _, out = run_action(lambda c: android.wait_for_unlock(c, c.repo_root / "android", None), ctx)
        self.assertIn("Allow USB debugging", out)
        self.assertIn("device ready.", out)

    def test_waits_for_the_keyguard(self):
        ctx = self.ctx(adb("SER device", ["mKeyguardShowing=true", "mKeyguardShowing=false"]))
        _, out = run_action(lambda c: android.wait_for_unlock(c, c.repo_root / "android", None), ctx)
        self.assertEqual(out.count("waiting for Android unlock"), 1)
        self.assertIn("unlocked.", out)

    def test_wifi_phone_pins_one_transport_for_the_keyguard_check(self):
        # Real adb refuses a bare `adb shell` with two transports attached.
        host = ScriptedHost(adb(WIFI_PHONE, bare_shell_error=True))
        run_action(lambda c: android.wait_for_unlock(c, c.repo_root / "android", None),
                   context(host, DEVPANEL_ADB=STAND_IN_ADB))
        self.assertIn([STAND_IN_ADB, "-s", "192.168.2.137:33045", "shell", "dumpsys", "window"],
                      host.captured)

    def test_deploy_passes_the_resolved_serial_to_gradle(self):
        host = ScriptedHost(adb("SER device"))
        press(context(host, Path("/wt"), DEVPANEL_ADB=STAND_IN_ADB), "movies", "deploy-android")
        self.assertEqual(host.execed, (Path("/wt/android"), ["/wt/scripts/android-signed", "./gradlew", "runOnDevice", "-Pserial=SER"]))

    def test_deploy_without_adb_leaves_the_pick_to_gradle(self):
        host = ScriptedHost()
        press(context(host, DEVPANEL_ADB="/no/such/adb"), "movies", "deploy-android")
        self.assertEqual(host.execed, (Path("/repo/android"), ["/repo/scripts/android-signed", "./gradlew", "runOnDevice"]))


if __name__ == "__main__":
    unittest.main()

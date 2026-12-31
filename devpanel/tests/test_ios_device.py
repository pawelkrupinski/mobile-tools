"""Device picking, the unlock waits and the launch retry (ported from movies' test_devpanel.py)."""
from __future__ import annotations

import unittest
from typing import Callable, Tuple

from support import (IPAD, IPHONE_15, IPHONE_17, LAUNCH_LOCKED, LOCKED_SINCE_BOOT, UNLOCKED, ScriptedHost,
                     captured_output, context, devicectl, fixture, with_transports)
import host as host_module
import ios_device

DEVICES = fixture("devicectl-list-devices.json")


def run_action(action: Callable[[host_module.Context], object], ctx: host_module.Context) -> Tuple[object, str]:
    return captured_output(lambda: action(ctx))


class IosDevicePickTest(unittest.TestCase):
    """Trimmed from a real `devicectl list devices`: an unreachable iPhone 15
    listed FIRST, the cabled iPhone 17 (no `reality` key at all), an iPad on
    Wi-Fi, simulators. The old xctrace resolver picked the dead iPhone 15."""

    def test_picks_the_cabled_iphone_not_the_first_listed(self):
        self.assertEqual(ios_device.pick_cabled(DEVICES), IPHONE_17)

    def test_swapping_iphones_follows_the_cable(self):
        doc = with_transports(IPHONE_15="wired", IPHONE_17=None)
        self.assertEqual(ios_device.pick_cabled(doc), IPHONE_15)

    def test_no_cable_falls_back_to_wifi(self):
        self.assertEqual(ios_device.pick_cabled(with_transports(IPHONE_17=None)), IPAD)

    def test_nothing_reachable_picks_nothing_and_never_a_simulator(self):
        self.assertIsNone(ios_device.pick_cabled(with_transports(IPHONE_17=None, IPAD=None)))


class IosLockTest(unittest.TestCase):
    def test_unlocked_enough(self):
        self.assertTrue(ios_device.unlocked_enough(UNLOCKED))
        self.assertTrue(ios_device.unlocked_enough(
            {"result": {"passcodeRequired": False, "unlockedSinceBoot": False}}))
        self.assertFalse(ios_device.unlocked_enough(LOCKED_SINCE_BOOT))

    def test_lock_error_classifier(self):
        self.assertTrue(ios_device.LOCK_ERROR.search(LAUNCH_LOCKED))
        self.assertFalse(ios_device.LOCK_ERROR.search(
            'error: Signing for "Kinowo" requires a development team.'))

    def test_wait_announces_then_proceeds_once_unlocked(self):
        host = ScriptedHost(devicectl(lock_states=[LOCKED_SINCE_BOOT, None, UNLOCKED]))
        _, out = run_action(lambda c: ios_device.wait_for_unlock(c, IPHONE_17), context(host))
        self.assertEqual(out.count("waiting for iPhone to be unlocked"), 1)
        self.assertIn("unlocked.", out)
        self.assertEqual(host.sleeps, 2)

    def test_wait_is_silent_when_already_unlocked(self):
        host = ScriptedHost(devicectl(lock_states=[UNLOCKED]))
        _, out = run_action(lambda c: ios_device.wait_for_unlock(c, IPHONE_17), context(host))
        self.assertEqual((out, host.sleeps), ("", 0))

    def test_locked_launch_is_retried_until_unlock(self):
        replies = [(1, LAUNCH_LOCKED), (0, "Launched application")]
        host = ScriptedHost(lambda cmd: replies.pop(0))
        rc, out = run_action(lambda c: ios_device.run_unlocked(c, ["launch"]), context(host))
        self.assertEqual(rc, 0)
        self.assertIn("the app will launch as soon as you unlock it", out)
        self.assertEqual(len(host.captured), 2)

    def test_non_lock_failure_propagates_its_exit_code(self):
        host = ScriptedHost(lambda cmd: (70, 'error: Signing for "Kinowo" requires a development team.'))
        rc, _ = run_action(lambda c: ios_device.run_unlocked(c, ["launch"]), context(host))
        self.assertEqual((rc, len(host.captured)), (70, 1))


if __name__ == "__main__":
    unittest.main()

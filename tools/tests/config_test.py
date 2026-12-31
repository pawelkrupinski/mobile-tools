from __future__ import annotations

import unittest

from mobile_tools.config import ConfigError, parse


class ConfigTest(unittest.TestCase):
    def test_defaults_and_values(self) -> None:
        config = parse('[ios]\nscheme = "App"\n')
        self.assertEqual(("App", "ios", ""), (config.ios.scheme, config.ios.directory, config.ios.team_id))

    def test_a_misspelt_key_is_refused(self) -> None:
        with self.assertRaisesRegex(ConfigError, "teamid"):
            parse('[ios]\nteamid = "X"\n')

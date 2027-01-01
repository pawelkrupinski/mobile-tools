"""Services: each starts on freed ports in its own console, and its `stop` frees them without starting anything."""
from __future__ import annotations

import json
import unittest
from pathlib import Path
from typing import Callable, Dict, List, cast

from support import CONFIGS, Json, ScriptedHost, context, press
import config

ROOT = Path("/wt")


def lsof(port: int) -> List[str]:
    return ["lsof", "-ti", f"tcp:{port}", "-sTCP:LISTEN"]


class RunTest(unittest.TestCase):
    def test_start_frees_every_port_then_hands_the_console_to_the_command(self) -> None:
        for name, ports, where, command in (("api", [8080, 8888], ROOT, ["./run-api.sh"]),
                                            ("site", [3000], ROOT / "site", ["yarn", "dev"])):
            with self.subTest(name):
                host = ScriptedHost(lambda cmd: (1, ""))
                press(context(host, ROOT), "services", name)
                self.assertEqual((host.captured, host.execed), ([lsof(port) for port in ports], (where, command)))

    def test_stop_frees_every_port_and_starts_nothing(self) -> None:
        host = ScriptedHost(lambda cmd: (1, ""))
        rc, out = press(context(host, ROOT), "services", "api", "stop")
        self.assertEqual((rc, host.captured, host.execed), (0, [lsof(8080), lsof(8888)], None))
        self.assertIn("free :8888", out)


class ConfigTest(unittest.TestCase):
    def raw(self) -> Json:
        return cast(Json, json.loads((CONFIGS / "services.json").read_text()))

    def test_a_service_has_its_own_console_which_keeps_its_scrollback(self) -> None:
        parsed = config.parse(self.raw())
        self.assertEqual([(c.id, c.title, c.clears_on_run) for c in parsed.consoles],
                         [("api", "api", False), ("site", "site", False)])

    def broken(self, change: Callable[[Dict[str, object]], None], message: str) -> None:
        raw = self.raw()
        change(cast(List[Dict[str, object]], raw["services"])[1])
        with self.assertRaisesRegex(config.ConfigError, message):
            config.parse(raw)

    def test_mistakes_are_named(self) -> None:
        self.broken(lambda s: s.update(port=1), "unknown key port")
        self.broken(lambda s: s.update(ports=["3000"]), "ports must be a list of numbers")
        self.broken(lambda s: s.update(ports=[True]), "ports must be a list of numbers")
        self.broken(lambda s: s.update(open_url="localhost:3000"), "open_url")
        self.broken(lambda s: s.update(id="api"), "api is named twice")
        self.broken(lambda s: s.__delitem__("action"), "action must be a command")
        self.broken(lambda s: s.update(action={"kind": "free-port", "port": 1}), "action must be a command")
        self.broken(lambda s: cast(Dict[str, object], s["action"]).update(free_port=3000), "ports in the service's ports")


if __name__ == "__main__":
    unittest.main()

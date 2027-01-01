#!/usr/bin/env bash
# Purpose: DevPanel gate: the actions against scripted devices, the reapers against real processes, the panel built and self-tested
# macOS runs the panel under its own /usr/bin/python3 (3.9), so the tests do too; Linux (CI) has no such path. There the
# Swift build test is skipped (no swiftc), which -v prints.
cd "$(dirname "$0")" || exit 2
python=python3
[ "$(uname)" = Darwin ] && python=/usr/bin/python3
exec "$python" -B -m unittest discover -v -s tests

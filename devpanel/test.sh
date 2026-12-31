#!/usr/bin/env bash
# Purpose: DevPanel gate: the actions against scripted devices, the reapers against real processes, the panel built and self-tested
cd "$(dirname "$0")" && exec /usr/bin/python3 -B -m unittest discover -v -s tests

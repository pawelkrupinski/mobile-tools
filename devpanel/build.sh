#!/usr/bin/env bash
# Purpose: Compile a product's DevPanel.app from its config, self-test it and (unless --no-open) open it
#
#   build.sh <config.json> [--no-open]
#
# The bundle lands in build/ beside the config, with the runner's and config's absolute paths baked into
# Info.plist, so it keeps working if copied to /Applications. Re-run after moving either repository.
set -euo pipefail
if [[ $# -lt 1 ]]; then
  echo "usage: build.sh <config.json> [--no-open]" >&2
  exit 2
fi
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
APP="$(dirname "$CONFIG")/build/DevPanel.app"
MACOS="$APP/Contents/MacOS"

echo "▶ Compiling DevPanel.app"
rm -rf "$APP"
mkdir -p "$MACOS"
# Before the compile: a config mistake is reported at once.
/usr/bin/python3 -B "$HERE/scripts/bundle.py" "$CONFIG" "$APP/Contents/Info.plist"
swiftc -O -o "$MACOS/DevPanel" "$HERE"/DevPanel/*.swift

echo "▶ Self-test"
DEVPANEL_SELFTEST=1 DEVPANEL_SELFTEST_RUNNER="$HERE/scripts/devpanel.py" DEVPANEL_SELFTEST_CONFIG="$CONFIG" \
  "$MACOS/DevPanel"

echo "  built:  $APP"
echo "  config: $CONFIG"

if [[ "${2:-}" != "--no-open" ]]; then
  open "$APP"
  echo "▶ Launched (look top-right of the screen; also a menu-bar icon)."
fi

# Switching the older panels to this one

movies, the bitcashier mobile apps and bitcashier core run this panel; recommend does not yet.
`tests/test_current_panels.py` holds the command lists its current panel runs.

## recommend

Keep: `tests/configs/recommend.json` as `tools/devpanel/devpanel.json`, and a `runDevPanel.sh` that runs
`"$MOBILE_TOOLS_ROOT/devpanel/build.sh" tools/devpanel/devpanel.json`.

Delete `tools/devpanel/DevPanel/main.swift` (724 lines), `scripts/` (`lib.sh` 177, `deploy-ios.sh`
105, `deploy-android.sh` 53, `test-android.sh` 6), `build.sh` (42), `test.sh` (53), `README.md` (37).

Differences to accept:
- An "Android tests" button appears (its README and script have it; its `main.swift` does not).
- Simulators are no longer install targets (devicectl lists them as iOS devices).
- The signature-mismatch reinstall now runs: under `set -e` the old script stopped before reaching it.
- It gains the wired-first / mDNS-alias handling of `adb devices`, and a second console is not needed.

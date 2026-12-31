# Switching the older panels to this one

Not done yet; neither repository was edited. `tests/test_current_panels.py` holds the command lists
their current panels run.

## movies

Keep: `tests/configs/movies.json`, copied to `tools/devpanel/devpanel.json` (`repo_root` is already
`../..`), and a `runDevPanel.sh` that runs `"$MOBILE_TOOLS_ROOT/devpanel/build.sh"
tools/devpanel/devpanel.json`.

Delete from `tools/devpanel/`: `DevPanel/main.swift` (819 lines), `scripts/devpanel.py` (434),
`test_devpanel.py` (445), `fixtures/devicectl-list-devices.json` (138), `build.sh` (43), `test.sh`
(6); cut `README.md` to what is movies' own (signing, Wi-Fi adb, the web sign-in keys).

Also change, in the same commit:
- `repochecks/.../deploy/DevServerHeapCanarySpec.scala` reads `scripts/devpanel.py` for `run_web`: read
  `devpanel.json` instead.
- `scripts/hooks/lint-registry-test.sh` (the `devpanel.py` cases), `scripts/tool_catalogue_test.py`
  (the `tools/devpanel/build.sh` area case), `scripts/tool-catalogue/migration-classes.tsv`, the
  generated `docs/tools.md`, and any gate or CI step running `tools/devpanel/test.sh`.

Differences to accept: console labels are the button titles; the menu items name "movies DevPanel".

## recommend

Keep: `tests/configs/recommend.json` as `tools/devpanel/devpanel.json`, and the same thin
`runDevPanel.sh`.

Delete `tools/devpanel/DevPanel/main.swift` (724 lines), `scripts/` (`lib.sh` 177, `deploy-ios.sh`
105, `deploy-android.sh` 53, `test-android.sh` 6), `build.sh` (42), `test.sh` (53), `README.md` (37).

Differences to accept:
- An "Android tests" button appears (its README and script have it; its `main.swift` does not).
- Simulators are no longer install targets (devicectl lists them as iOS devices).
- The signature-mismatch reinstall now runs: under `set -e` the old script stopped before reaching it.
- It gains the wired-first / mDNS-alias handling of `adb devices`, and a second console is not needed.

## bitcashier core (a third copy, not asked for)

`core/tools/devpanel` (a 613-line `main.swift` booting api and dashboards) fits this panel as
`command` buttons with one console each; its `scripts/run-*.sh` and `lib.sh` stay.

# mobile-tools

Shared by the mobile apps of movies (Kinowo) and bitcashier: the /mobile release page, the command
that ships one version to the App Store and Google Play, the store clients, and the test, simulator,
signing, tagging and store-image tools,
and the headless Android emulator for UI tests.

- Nothing product-specific lives here. Each product passes a typed config: ids, paths, languages,
  secret names.
- It may use fleetkit's page, html and process helpers as a dependency. fleetkit never depends on it
  and holds no mobile code.
- Code quality checks stay in the `ratchets` library; the DevPanel app is `pawelkrupinski/devpanel`.

## The /mobile page and the release lane (`src/`, `web/`)

TypeScript, shipped as source and consumed as a git dependency on a tag (`#vX.Y.Z`), like fleetkit.
`src/mobile` is the page, `src/mobile-release` the lane, `src/app-stores` the store clients and the
vault, `src/host` the command, HTTP, file and clock adapters (their own: fleetkit's command runner
has no process-group kill or added environment, and its HTTP client only GET and POST).

A product supplies one `MobileProject` (`mobile-tools/config`): slug, checkout, GitHub repository,
`appRoot` ("" or "mobile/"), `sharedPaths` both apps bundle, app ids, store languages with their
generic "What's new" line, vault namespace and key names, Gradle variable prefix, state directory and
JDKs. Its dashboard adds `createLiveMobilePage({ project, wake, run, http })`
(`mobile-tools/mobile/production`) to its pages.

### The release command

A product's dashboard has a two-line entry, `await mobileShip(PROJECT, process.argv.slice(2))`
(`mobile-tools/mobile-release/main`), and the app repository a script that runs it. For bitcashier,
`mobile/scripts/mobile-ship.sh` in the dashboard repository:

```bash
#!/usr/bin/env bash
set -euo pipefail
DASHBOARD="${VERSION_DASHBOARD_DIR:-$HOME/bitcashier/version-dashboard}"
[ -d "$DASHBOARD/node_modules" ] || npm --prefix "$DASHBOARD" ci --silent
exec "$DASHBOARD/node_modules/.bin/tsx" "$DASHBOARD/src/mobile-ship.ts" "$@"
```

Options: `--dry-run`, `--version X.Y.Z`, `--force`, `--only ios|android`, `--notes-dir DIR`.

### What the app repository provides, under `appRoot`

- `mobile-version.txt`, `ios/`, `android/`.
- `scripts/mobile-ship.sh` (above): the page runs this, under `secrets run` with the configured keys.
- `scripts/mobile-release.sh <version> --here`: writes the version everywhere and commits it as
  `Release mobile <version>`, touching only `appRoot` (the lane refuses to push otherwise).
- `scripts/ios-release.sh`: test, archive, upload, tag `mobile-ios-<version>`; leaves altool's output,
  with its `Delivery UUID`, in `ios/build/release/upload.log`. It reads the App Store Connect key from
  the environment (`[ios] key_prefix` + the names above); by hand, run it under `secrets run`.
- `scripts/tag-mobile-release.sh android <version> <sha>`: tags `mobile-android-<version>`.
- `android/`: `./gradlew :app:testDebugUnitTest :app:publishReleaseBundle` (gradle-play-publisher, to
  `internal`), signing from `<PREFIX>_RELEASE_STORE_FILE`, `_STORE_PASSWORD`, `_KEY_ALIAS`,
  `_KEY_PASSWORD`, the version code from `<PREFIX>_VERSION_CODE`, and the Play account from the file
  `<PREFIX>_PLAY_CREDENTIALS_FILE`.

`androidSigned` (`mobile-tools/mobile-release/android-signed`) runs any command with that signing
environment, for a signed build on a device.

## Checking

`bin/check` runs everything: lint, the TypeScript and Python tests, and the ratchets
library's gates. It needs `npm ci` and the `vendor/ratchets` submodule; a missing tool is exit 2.
CI (`.github/workflows/ci.yml`) runs the same command.

## Mutation testing

StrykerJS over `src/` and `web/` (`stryker.config.json`; only log calls below ERROR are ignored). CI runs it, not the laptop:
`mutation.yml` weekly and from scratch (the verdict, judged by `ratchets.mutants_gate` against `quality/mutants-baseline.tsv`),
`mutation-changed.yml` after a push over the changed files (a report in the job summary). To try one file here:
`npx stryker run --mutate src/<file>.ts`. A mutant only a subprocess test would catch shows as a survivor.

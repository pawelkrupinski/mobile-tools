# Mobile tools shared by movies and Bitcashier

**Target library: `mobile-tools`** (`~/projects/mobile-tools`), as `tools/`. Stdlib-only Python 3.11+, typed config,
processes and files behind `mobile_tools/system.py` (live: `mobile_tools/live.py`), tests with their in-memory twins. Nothing product-specific.

    PYTHONPATH=<here> python3 -B -m mobile_tools <command>      # reads the nearest mobile-tools.toml at or above cwd
    PYTHONPATH=<here>:<here>/tests python3 -B -m unittest discover -s <here>/tests -p '*_test.py'

| command | replaces in movies |
|---|---|
| `version` | `scripts/mobile_release.py` (+test), `scripts/mobile-release.sh`, `scripts/mobile-version-check.sh` |
| `tag` | `scripts/tag-mobile-release.sh` (+test) |
| `signed` | the env-checking half of `scripts/android-signed`; reading keys from a vault stays with the release lane |
| `ios-release` | `scripts/ios_release.py`, `ios-release.sh` (+tests); the key comes from the environment (`key_prefix`), as `secrets run` gives it |
| `compile-check` | `scripts/ios_compile_check.py`, `ios-compile-check.sh` (+tests) |
| `simulators` | `scripts/ios-simulators` (+`ios-simulators-test.sh`) |
| `destination` | `scripts/ci/ios-sim-destination.sh` (+test); its `IOS_SIM_DEVICE` is `[simulators] device` |
| `swift-shuffled`, `devtest-shuffled` | `ios/scripts/swift_test_shuffled.py`, `android/scripts/devtest_shuffled.py`, `scripts/lib/mobile/seeded_order.py` (+tests) |
| `devtest` | `android/scripts/devtest.sh` |
| `screenshots` | the capture-and-size-check part of `ios/scripts/store_screenshots.py`, `android/scripts/store_screenshots*.py`, `lib/mobile/store_screenshots_common.py` |
| `gradle/warm-dependencies.init.gradle` | `android/scripts/warm-dependencies.init.gradle` |

Not extracted: the store-image picker and its schedule (`scripts/store_images.py`, `lib/mobile/store_images`,
`store_sets.py`, `store_graphics.py`): tied to Kinowo's cities and screen walk.

## Config (`mobile-tools.toml` at the product's root; every key in `mobile_tools/config.py`, an unknown key is an error)

What movies would pass:

```toml
[product]
version_file = "mobile-version.txt"
[ios]
project = "ios/Kinowo.xcodeproj"
scheme = "Kinowo"
bundle_id = "dev.kinowo.Kinowo"
team_id = "<its team>"
provisioning_profile = "Kinowo App Store"
key_prefix = ""
minimum_sdk = "27.1"
linux_image = "swift:6.2"
[android]
application_id = "net.pawel.kinowo"
debug_flag = "-PdebugSuffix"
signing_variables = ["KINOWO_RELEASE_STORE_FILE", "KINOWO_RELEASE_STORE_PASSWORD", "KINOWO_RELEASE_KEY_ALIAS", "KINOWO_RELEASE_KEY_PASSWORD"]
[simulators]
ledger = "~/.cache/movies-ios-simulators"
governor = ["scripts/gov-run", "--job", "ios-simulator", "--cores", "6", "--"]
```

Bitcashier's is `bitcashier/mobile/mobile-tools.toml`.

## Differences from movies' scripts, to check before movies adopts

- `version` requires every `MARKETING_VERSION` to agree but not exactly four of them; it also checks that the Android
  build file reads the version file.
- `devtest` has no `--skip-live-youtube`: movies passes
  `-Pandroid.testInstrumentationRunnerArguments.notAnnotation=pl.kinowo.RequiresLiveYouTube` as a gradle word.
- `compile-check` names its Linux volume after the image and checkout (`linux_image` empty = no Linux build).
- `ios-release` takes the App Store Connect key from the environment only: a run by hand goes under `secrets run`.

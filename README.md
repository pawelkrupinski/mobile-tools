# mobile-tools

Shared by the mobile apps of movies (Kinowo) and bitcashier: the /mobile release page, the command
that ships one version to the App Store and Google Play, the store clients, and the test, simulator,
signing, tagging and store-image tools.

- Nothing product-specific lives here. Each product passes a typed config: ids, paths, languages,
  secret names.
- It may use fleetkit's page, html and process helpers as a dependency. fleetkit never depends on it
  and holds no mobile code.
- Code quality checks stay in the `ratchets` library.

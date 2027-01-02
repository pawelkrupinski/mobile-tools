/**
 * WHAT DIFFERS BETWEEN THE PRODUCTS THIS PAGE AND LANE SERVE, and nothing else. Both products keep
 * the same shape under `appRoot`: `ios/`, `android/`, `mobile-version.txt` and the scripts
 * `scripts/{mobile-ship,mobile-release,ios-release,tag-mobile-release}.sh`, with the tags
 * `mobile-<platform>-<version>` (their prefix keeps them apart from a shared repository's own) and
 * the bump commit `Release mobile <version>`. Those are the package, not configuration.
 */

import type { BundleId, VaultKeyName } from "./ids.js";

/** The vault key each credential is stored under. */
export interface SecretNames {
  readonly ascKeyId: VaultKeyName;
  readonly ascIssuerId: VaultKeyName;
  /** The App Store Connect `.p8` key's text. */
  readonly ascKey: VaultKeyName;
  readonly playServiceAccount: VaultKeyName;
  /** The Android upload keystore, base64. */
  readonly keystore: VaultKeyName;
  readonly storePassword: VaultKeyName;
  readonly keyAlias: VaultKeyName;
  readonly keyPassword: VaultKeyName;
}

export interface IosApp {
  /** App Store Connect's numeric app id; absent, it is looked up by `bundleId`. */
  readonly id?: string;
  readonly bundleId: BundleId;
  /** Each App Store locale's privacy-policy link, set on every release; empty: left alone. */
  readonly privacyPolicyUrls: Readonly<Record<string, string>>;
}

export interface MobileProject {
  /** Short product name: it names the release's worktree, lock, logs and keystore file. */
  readonly slug: string;
  /** The checkout the apps are released from. */
  readonly repoDir: string;
  /** Its repository on GitHub, `owner/name`: what `origin` has to point at. */
  readonly githubRepo: string;
  /** Where the apps live in it: "" at the root, or a folder with its slash ("mobile/"). */
  readonly appRoot: string;
  /** Paths outside `ios/` and `android/` that both apps bundle, from the repository root: a change
   * there is a change to both apps. */
  readonly sharedPaths: readonly string[];
  readonly ios: IosApp;
  readonly androidPackage: string;
  /** The store languages "What's new" is offered in, each with the line a release without its own
   * text ships; `en` is also the fallback for any other locale. */
  readonly genericNotes: Readonly<Record<string, string>>;
  readonly vault: { readonly namespace: string; readonly names: SecretNames };
  /** The prefix of the variables Gradle signs from: `<prefix>_RELEASE_STORE_FILE`, …, `<prefix>_VERSION_CODE`. */
  readonly gradleEnvPrefix: string;
  /** Where the page keeps a release run's state, log and exit code; outside every checkout. */
  readonly stateDir: string;
  /** JDKs for Gradle, the first that exists wins (launchd's PATH has none). */
  readonly javaHomes: (home: string) => readonly string[];
}

/** The App Store Connect, Play and signing keys, as `secrets run` is given them. */
export const secretNames = (project: Pick<MobileProject, "vault">): readonly string[] => Object.values(project.vault.names);

export const languages = (project: Pick<MobileProject, "genericNotes">): readonly string[] => Object.keys(project.genericNotes);

/** The vault namespace's key names as movies and bitcashier both spell them, behind a product's own prefixes. */
export function conventionalSecretNames(prefix: { readonly stores: string; readonly signing: string }): SecretNames {
  return {
    ascKeyId: `${prefix.stores}APP_STORE_KEY_ID`,
    ascIssuerId: `${prefix.stores}APP_STORE_ISSUER_ID`,
    ascKey: `${prefix.stores}APP_STORE_KEY_P8`,
    playServiceAccount: `${prefix.stores}PLAY_SERVICE_ACCOUNT_JSON`,
    keystore: `${prefix.signing}_RELEASE_KEYSTORE_BASE64`,
    storePassword: `${prefix.signing}_RELEASE_STORE_PASSWORD`,
    keyAlias: `${prefix.signing}_RELEASE_KEY_ALIAS`,
    keyPassword: `${prefix.signing}_RELEASE_KEY_PASSWORD`,
  };
}

type Layout = Pick<MobileProject, "appRoot" | "sharedPaths">;

export const versionFile = ({ appRoot }: Layout): string => `${appRoot}mobile-version.txt`;

/** What one platform's app is built from: its folder and what both apps bundle. */
export const platformPaths = ({ appRoot, sharedPaths }: Layout, platform: "ios" | "android"): readonly string[] => [`${appRoot}${platform}`, ...sharedPaths];

/** Everything that ships: a change anywhere else in the repository needs no release. */
export const appPaths = (layout: Layout): readonly string[] => [`${layout.appRoot}ios`, `${layout.appRoot}android`, versionFile(layout), ...layout.sharedPaths];

/** The remote the release lane and the page's tag reads use; scripts/tag-mobile-release.sh pushes its tags to the same name. */
export const RELEASE_REMOTE = "origin";

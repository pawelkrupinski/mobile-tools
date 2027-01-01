/**
 * The lane and page bound to Kinowo's config, as test data: the suites came from movies with its
 * recorded store answers (fixtures/), and hold the behaviour that product had.
 */
import { join } from "node:path";
import * as clients from "../src/app-stores/clients.js";
import * as vault from "../src/app-stores/vault.js";
import { conventionalSecretNames, secretNames, type MobileProject } from "../src/config.js";
import type { Executor } from "../src/host/exec.js";
import type { HttpClient } from "../src/host/http.js";
import type { WorkFiles } from "../src/host/files.js";
import { buildMobile as build, type MobileSources as Sources } from "../src/mobile/build.js";
import { MobileLive as Live, type MobileLiveOptions } from "../src/mobile/live.js";
import { emptyMobileState as empty } from "../src/mobile/model.js";
import { createMobilePage as page } from "../src/mobile/page.js";
import { releaseEnvironment as environment } from "../src/mobile/release-wiring.js";
import { ReleaseRuns as Runs, type ReleaseRunsOptions } from "../src/mobile/release-run.js";
import * as stores from "../src/mobile/stores.js";
import * as ios from "../src/mobile-release/ios.js";
import { notesFrom as from } from "../src/mobile-release/notes.js";
import { release as run, type ReleaseDeps as Deps, type ReleaseOptions } from "../src/mobile-release/release.js";
import * as signing from "../src/mobile-release/signing.js";

export const KINOWO: MobileProject = {
  slug: "kinowo",
  repoDir: "/repo",
  githubRepo: "pawelkrupinski/movies",
  appRoot: "",
  sharedPaths: [],
  ios: {
    id: "6792566321",
    bundleId: "dev.kinowo.Kinowo",
    privacyPolicyUrls: {
      pl: "https://kinowo.net/privacy-policy?lang=pl",
      "en-GB": "https://showtimes.cc/uk/privacy-policy?lang=en",
      "en-US": "https://showtimes.cc/us/privacy-policy?lang=en",
      "de-DE": "https://showtimes.cc/de/privacy-policy?lang=de",
      "es-ES": "https://showtimes.cc/es/privacy-policy?lang=es",
    },
  },
  androidPackage: "net.pawel.kinowo",
  genericNotes: {
    pl: "Poprawki błędów i ulepszenia.",
    en: "Bug fixes and improvements.",
    de: "Fehlerbehebungen und Verbesserungen.",
    es: "Corrección de errores y mejoras.",
  },
  vault: { namespace: "movies", names: conventionalSecretNames({ stores: "", signing: "KINOWO" }) },
  gradleEnvPrefix: "KINOWO",
  stateDir: "/state",
  javaHomes: (home) => [join(home, ".sdkman", "candidates", "java", "current")],
};

export const LANGUAGES = ["pl", "en", "de", "es"];
const APP_ID = "6792566321";

export const RELEASE_SECRET_NAMES = secretNames(KINOWO);
export const ascApi = (secrets: vault.Secrets, http: HttpClient, now?: () => number) => clients.ascApi(secrets, KINOWO.vault.names, http, now);
export const playClient = (secrets: vault.Secrets, http: HttpClient, now?: () => number) =>
  clients.playClient(secrets, { packageName: KINOWO.androidPackage, serviceAccountName: KINOWO.vault.names.playServiceAccount }, http, now);
export const vaultSecrets = (exec: Executor, bin?: string) => vault.vaultSecrets(exec, KINOWO.vault.namespace, bin);

export const iosReleaseState = (get: (path: string) => Promise<unknown>, sleep?: clients.Sleep) => stores.iosReleaseState(get, KINOWO.ios, sleep);
export const emptyMobileState = () => empty({ languages: LANGUAGES, appRoot: "" });
export type MobileSources = Omit<Sources, "languages" | "appRoot" | "sharedPaths">;
export const buildMobile = (sources: MobileSources) => build({ languages: LANGUAGES, appRoot: "", sharedPaths: [], ...sources });
export class MobileLive extends Live {
  constructor(options: Omit<MobileLiveOptions, "shape">) {
    super({ shape: { languages: LANGUAGES, appRoot: "" }, ...options });
  }
}
export class ReleaseRuns extends Runs {
  constructor(options: Omit<ReleaseRunsOptions, "languages">) {
    super({ languages: LANGUAGES, ...options });
  }
}
/** The page with release runs that start nothing, for the cases that never press the button. */
export const createMobilePage = (wake: Parameters<typeof page>[0], live: Live, unlock: () => Promise<void>, releases: Runs = idleRuns()) =>
  page(wake, live, unlock, releases);
const idleRuns = () =>
  new ReleaseRuns({
    script: "/repo/scripts/mobile-ship.sh",
    cwd: "/repo",
    env: {},
    secrets: { bin: "/bin/secrets", namespace: "movies", names: [] },
    stateDir: "/state",
    processes: { spawn: () => 0, alive: () => false },
    files: { readTextOrNull: () => null, writeText: () => {}, ensureDir: () => {}, removeFile: () => {}, removeTree: () => {}, openAppend: () => 0, closeAppend: () => {} },
    now: () => 0,
    publish: () => {},
  });
export const releaseEnvironment = (home: string, exists: (path: string) => boolean, base: string) => environment(KINOWO.javaHomes(home), exists, base);

export type ReleaseDeps = Omit<Deps, "project">;
export const release = (deps: ReleaseDeps, options: ReleaseOptions) => run({ project: KINOWO, ...deps }, options);
export const notesFrom = (files: ReadonlyMap<string, string>) => from(files, KINOWO.genericNotes);
export const existingBuild = (asc: clients.AscApi, version: string) => ios.existingBuild(asc, APP_ID, version);
export const submitIos = (asc: clients.AscApi, submission: Omit<ios.IosSubmission, "appId" | "privacyPolicyUrls">, pace: ios.Pace) =>
  ios.submitIos(asc, { appId: APP_ID, privacyPolicyUrls: KINOWO.ios.privacyPolicyUrls, ...submission }, pace);
export const syncPrivacyPolicyUrls = (asc: clients.AscApi, pace: ios.Pace) =>
  ios.syncPrivacyPolicyUrls(asc, { id: APP_ID, urls: KINOWO.ios.privacyPolicyUrls }, pace);

type Keys = signing.KeyFiles | WorkFiles;
export const androidSigningEnv = (secrets: vault.Secrets, keyDir: string, files: Keys) => signing.androidSigningEnv({ project: KINOWO, secrets, files }, keyDir);
export const withAndroidSigning = <T>(secrets: vault.Secrets, keyDir: string, files: Keys, use: (env: Record<string, string>) => Promise<T>) =>
  signing.withAndroidSigning({ project: KINOWO, secrets, files }, keyDir, use);
export const runSigned = (secrets: vault.Secrets, argv: readonly string[], signed: signing.SignedRun, tmp: string, files: Keys) =>
  signing.runSigned({ project: KINOWO, secrets, files }, argv, signed, tmp);

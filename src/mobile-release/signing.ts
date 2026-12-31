/**
 * Android release signing out of the Touch ID vault -- the ONLY place it comes from. android/app/
 * build.gradle.kts reads nothing but the env vars `androidSigningEnv` returns; there is no file
 * fallback. Two callers: the release lane (release.ts's buildAndroid) and `scripts/android-signed`
 * (`runOnDevice` from a shell or the devpanel), so a local device run signs with the same key.
 */
import { join } from "node:path";
import type { WorkFiles } from "../host/files.js";
import type { Secrets } from "../app-stores/vault.js";
import type { MobileProject } from "../config.js";

/** Runs `argv` with `env` added to this process's environment; resolves to its exit code. */
/** What the signing keys need of the file system. */
export type KeyFiles = Pick<WorkFiles, "ensurePrivateDir" | "writePrivate" | "removeTree" | "makeTempDir">;

export type SignedRun = (argv: readonly string[], env: Readonly<Record<string, string>>) => Promise<number>;

/** What signing takes from a product. */
export type SigningProject = Pick<MobileProject, "slug" | "gradleEnvPrefix" | "vault">;

/** Where signing reads its keys and writes them for Gradle. */
export interface Signing {
  readonly project: SigningProject;
  readonly secrets: Secrets;
  readonly files: KeyFiles;
}

/**
 * Signing for a Gradle run: the passwords as env, the upload keystore and the Play service account as
 * owner-only files in `keyDir`.
 */
export async function androidSigningEnv({ project, secrets, files }: Signing, keyDir: string): Promise<Record<string, string>> {
  const { names } = project.vault;
  const prefix = project.gradleEnvPrefix;
  await files.ensurePrivateDir(keyDir);
  const storeFile = join(keyDir, `${project.slug}-release.jks`);
  const playFile = join(keyDir, "play-service-account.json");
  await files.writePrivate(storeFile, Buffer.from(await secrets(names.keystore), "base64"));
  await files.writePrivate(playFile, await secrets(names.playServiceAccount));
  return {
    [`${prefix}_RELEASE_STORE_FILE`]: storeFile,
    [`${prefix}_RELEASE_STORE_PASSWORD`]: await secrets(names.storePassword),
    [`${prefix}_RELEASE_KEY_ALIAS`]: await secrets(names.keyAlias),
    [`${prefix}_RELEASE_KEY_PASSWORD`]: await secrets(names.keyPassword),
    [`${prefix}_PLAY_CREDENTIALS_FILE`]: playFile,
  };
}

/** `use` with the signing env, `keyDir` removed as soon as it settles -- whether it succeeded or not. */
export async function withAndroidSigning<T>(signing: Signing, keyDir: string, use: (env: Record<string, string>) => Promise<T>): Promise<T> {
  try {
    return await use(await androidSigningEnv(signing, keyDir));
  } finally {
    await signing.files.removeTree(keyDir);
  }
}

/** `scripts/android-signed <command...>`: `argv` run with the signing env, its keys in a fresh dir under `tmpRoot`. */
export async function runSigned(signing: Signing, argv: readonly string[], run: SignedRun, tmpRoot: string): Promise<number> {
  if (argv.length === 0) throw new Error("usage: scripts/android-signed <command...>   e.g. scripts/android-signed ./gradlew runOnDevice");
  const keyDir = await signing.files.makeTempDir(tmpRoot, `${signing.project.slug}-android-signing-`);
  return withAndroidSigning(signing, keyDir, (env) => run(argv, env));
}

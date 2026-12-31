/** The real release runs: the product's mobile-ship.sh under the vault, detached. */
import { homedir } from "node:os";
import { join } from "node:path";
import { SECRETS_BIN } from "../app-stores/vault.js";
import { languages, secretNames, type MobileProject } from "../config.js";
import { nodeFiles, nodeRunFiles } from "../host/files.js";
import { systemClock, systemEnvironment } from "../host/system.js";
import type { MobileLive } from "./live.js";
import { detachedProcessesOver, ReleaseRuns } from "./release-run.js";

/**
 * What the release lane's builds need that launchd's PATH lacks: Gradle's JDK (sdkman's current
 * java) and the Android SDK, both where a login shell on this Mac finds them.
 */
export function releaseEnvironment(javaHomes: readonly string[], exists: (path: string) => boolean, basePath: string): Record<string, string> {
  const env: Record<string, string> = {};
  const path = [basePath];
  const java = javaHomes.find(exists);
  if (java !== undefined) {
    env.JAVA_HOME = java;
    path.unshift(join(java, "bin"));
  }
  const android = "/opt/homebrew/share/android-commandlinetools";
  if (exists(android)) env.ANDROID_HOME = android;
  env.PATH = path.filter(Boolean).join(":");
  return env;
}

/** The real release runs: the product's scripts/mobile-ship.sh under the vault. */
export function mobileReleaseRuns(project: MobileProject, live: MobileLive): ReleaseRuns {
  return new ReleaseRuns({
    script: join(project.repoDir, project.appRoot, "scripts", "mobile-ship.sh"),
    cwd: project.repoDir,
    env: releaseEnvironment(project.javaHomes(homedir()), (path) => nodeFiles.exists(path), systemEnvironment().PATH ?? ""),
    secrets: { bin: SECRETS_BIN, namespace: project.vault.namespace, names: secretNames(project) },
    stateDir: project.stateDir,
    processes: detachedProcessesOver(nodeRunFiles),
    files: nodeRunFiles,
    now: systemClock,
    publish: (run) => live.showRelease(run),
    languages: languages(project),
    blockers: () => live.store.get().state.blockers ?? [],
  });
}


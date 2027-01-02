/**
 * `scripts/android-signed <command...>` -- run a command (from android/: `./gradlew runOnDevice`) with
 * the release signing env out of the Touch ID vault, the same `androidSigningEnv` the release lane
 * uses. The keystore and Play key live in a fresh temp dir for the length of the command only. A
 * locked vault asks for Touch ID (once) instead of failing, so the DevPanel's deploy button works too.
 */
import { tmpdir } from "node:os";
import { nodeFiles } from "../host/files.js";
import { createCommandRunner, runOnTerminal } from "../host/exec.js";
import { messageOf } from "../host/failures.js";
import { unlockingWhenLocked, vaultSecrets } from "../app-stores/vault.js";
import { runSigned, type SigningProject } from "./signing.js";

/** `scripts/android-signed <command...>` for `project`; sets this process's exit code to the command's. */
export async function androidSigned(project: SigningProject, given: readonly string[]): Promise<void> {
  // Ctrl-C reaches the child (same process group); this process waits for it to exit so the
  // keys are removed, instead of dying first and leaving them behind.
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => {});
  const argv = given[0] === "--" ? given.slice(1) : given;
  try {
    const secrets = unlockingWhenLocked(vaultSecrets(createCommandRunner().run, project.vault.namespace));
    process.exitCode = await runSigned({ project, secrets, files: nodeFiles }, argv, runOnTerminal, tmpdir());
  } catch (error) {
    console.error(`✗ ${messageOf(error)}`);
    process.exitCode = 1;
  }
}

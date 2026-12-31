/**
 * `scripts/android-signed <command...>` -- run a command (from android/: `./gradlew runOnDevice`) with
 * the release signing env out of the Touch ID vault, the same `androidSigningEnv` the release lane
 * uses. The keystore and Play key live in a fresh temp dir for the length of the command only. A
 * locked vault asks for Touch ID (once) instead of failing, so the DevPanel's deploy button works too.
 */
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { nodeFiles } from "../host/files.js";
import { systemEnvironment } from "../host/system.js";
import { createCommandRunner } from "../host/exec.js";
import { unlockingWhenLocked, vaultSecrets } from "../app-stores/vault.js";
import { runSigned, type SignedRun, type SigningProject } from "./signing.js";

/** Interactive: the child shares this terminal, and runs for as long as it takes (no timeout). */
const inheritTerminal: SignedRun = (argv, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(argv[0] as string, argv.slice(1), { stdio: "inherit", env: { ...systemEnvironment(), ...env } });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });

/** `scripts/android-signed <command...>` for `project`; sets this process's exit code to the command's. */
export async function androidSigned(project: SigningProject, given: readonly string[]): Promise<void> {
  // Ctrl-C reaches the child (same process group); this process waits for it to exit so the
  // keys are removed, instead of dying first and leaving them behind.
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => {});
  const argv = given[0] === "--" ? given.slice(1) : given;
  try {
    const secrets = unlockingWhenLocked(vaultSecrets(createCommandRunner().run, project.vault.namespace));
    process.exitCode = await runSigned({ project, secrets, files: nodeFiles }, argv, inheritTerminal, tmpdir());
  } catch (error) {
    console.error(`✗ ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

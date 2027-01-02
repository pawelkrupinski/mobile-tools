/** The real dependencies of a release run: processes, both stores, the vault, files and the clock. */
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { ascApi, playClient } from "../app-stores/clients.js";
import { secretsFromEnvironmentFirst, vaultSecrets } from "../app-stores/vault.js";
import type { MobileProject } from "../config.js";
import { createCommandRunner, processAlive } from "../host/exec.js";
import { describeFailure } from "../host/failures.js";
import { nodeFiles } from "../host/files.js";
import { checkedHttp } from "../host/http.js";
import { systemClock, systemEnvironment } from "../host/system.js";
import type { ReleaseDeps } from "./deps.js";

const GIT_TIMEOUT_MS = 10_000;

export async function liveDeps(project: MobileProject): Promise<ReleaseDeps> {
  // The MAIN checkout, even when the config names a worktree: android/local.properties is gitignored
  // and lives only there. (Every key -- App Store, Play, the upload keystore -- is in the Touch ID vault.)
  const { run } = createCommandRunner();
  const http = checkedHttp();
  const gitCommonDir = ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"];
  const commonDir = await run(gitCommonDir, { timeoutMs: GIT_TIMEOUT_MS, cwd: project.repoDir });
  if (commonDir.code !== 0) throw new Error(describeFailure(gitCommonDir, commonDir));
  // Run from the /mobile page, the keys arrive in the environment (see `secretNames`).
  const secrets = secretsFromEnvironmentFirst(systemEnvironment(), vaultSecrets(run, project.vault.namespace).get);
  const stamp = () => new Date(systemClock()).toTimeString().slice(0, 8);
  return {
    project,
    asc: ascApi(secrets, project.vault.names, http),
    play: playClient(secrets, { packageName: project.androidPackage, serviceAccountName: project.vault.names.playServiceAccount }, http),
    secrets,
    run,
    sleep: (ms) => new Promise((wake) => setTimeout(wake, ms)),
    log: (line) => console.log(`${stamp()} ${line}`),
    nowSeconds: () => Math.floor(systemClock() / 1000),
    repoDir: dirname(commonDir.stdout.trim()),
    workDir: tmpdir(),
    files: nodeFiles,
    processes: { pid: process.pid, alive: processAlive },
  };
}

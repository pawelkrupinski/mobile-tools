/**
 * Whether the checkout the page reads is there to be released from. A product being set up is
 * missing pieces for days; each is named, rather than surfacing as a git failure.
 */
import { join } from "node:path";
import type { MobileProject } from "../config.js";
import type { Executor } from "../host/exec.js";

export interface RepositoryCheck {
  /** False: there is no git checkout to read at all. */
  readonly readable: boolean;
  /** Why a release cannot start from it; empty when it can. */
  readonly problems: readonly string[];
}

const GIT_TIMEOUT_MS = 10_000;

export type Checkout = Pick<MobileProject, "repoDir" | "appRoot" | "githubRepo">;

export async function checkRepository(run: Executor, exists: (path: string) => boolean, { repoDir, appRoot, githubRepo }: Checkout): Promise<RepositoryCheck> {
  if (!exists(join(repoDir, ".git"))) return { readable: false, problems: [`there is no checkout at ${repoDir}`] };
  const parts = [`${appRoot}ios/`, `${appRoot}android/`, `${appRoot}mobile-version.txt`];
  const missing = parts.filter((part) => !exists(join(repoDir, part))).map((part) => `${part} is missing from ${repoDir}`);
  const remote = await run(["git", "remote", "get-url", "origin"], { cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS });
  const onGitHub = remote.code === 0 && /github\.com/.test(remote.stdout) && remote.stdout.trim().replace(/\.git$/, "").endsWith(githubRepo);
  return { readable: true, problems: onGitHub ? missing : [...missing, `${repoDir} has no origin remote on github.com/${githubRepo}`] };
}

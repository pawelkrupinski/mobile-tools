/** What a release run works through: handed to it whole by its root (live.ts), or by a test. */
import { RELEASE_REMOTE, type MobileProject } from "../config.js";
import type { Executor } from "../host/exec.js";
import { describeFailure } from "../host/failures.js";
import type { WorkFiles } from "../host/files.js";
import type { AscApi, PlayApi, Sleep } from "../app-stores/clients.js";
import type { Secrets } from "../app-stores/vault.js";

export const MINUTE = 60_000;

export interface ReleaseDeps {
  readonly project: MobileProject;
  readonly asc: AscApi;
  readonly play: PlayApi;
  readonly run: Executor;
  readonly sleep: Sleep;
  readonly log: (line: string) => void;
  readonly nowSeconds: () => number;
  /** The Touch ID vault: the Android upload keystore, its passwords and the Play service account. */
  readonly secrets: Secrets;
  /** The main checkout (android/local.properties lives only there). */
  readonly repoDir: string;
  /** Where the release worktree and build logs go. */
  readonly workDir: string;
  readonly files: WorkFiles;
  /** This process's id, and whether another is running: the release lock's owner and its staleness. */
  readonly processes: { readonly pid: number; alive(pid: number): boolean };
}


export class Git {
  constructor(private readonly deps: ReleaseDeps) {}

  async run(args: readonly string[], cwd = this.deps.repoDir, env?: Record<string, string>): Promise<string> {
    const argv = ["git", ...args];
    const result = await this.deps.run(argv, { cwd, timeoutMs: 5 * MINUTE, ...(env ? { env } : {}) });
    if (result.code !== 0) throw new Error(describeFailure(argv, result));
    return result.stdout.trim();
  }

  async succeeds(args: readonly string[], cwd = this.deps.repoDir): Promise<boolean> {
    return (await this.deps.run(["git", ...args], { cwd, timeoutMs: 5 * MINUTE })).code === 0;
  }

  /** Every mobile-* tag on the release remote → the commit it points at (peeled). */
  async remoteTags(): Promise<Map<string, string>> {
    const tags = new Map<string, string>();
    for (const line of (await this.run(["ls-remote", "--tags", RELEASE_REMOTE, "refs/tags/mobile-*"])).split("\n")) {
      const [sha, ref] = line.split("\t");
      if (!sha || !ref) continue;
      const name = ref.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, "");
      // An annotated tag lists the tag object then the peeled commit (`^{}`); the commit wins.
      if (ref.endsWith("^{}") || !tags.has(name)) tags.set(name, sha);
    }
    return tags;
  }
}

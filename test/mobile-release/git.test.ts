import { describe, expect, it } from "vitest";
import type { CommandOptions, CommandResult } from "../../src/host/exec.js";
import { Git, type ReleaseDeps } from "../../src/mobile-release/deps.js";

/** Git over an executor answering `result` to everything, recording what it was asked. */
function git(result: Partial<CommandResult> = {}) {
  const ran: { argv: readonly string[]; options: CommandOptions }[] = [];
  const run = async (argv: readonly string[], options: CommandOptions): Promise<CommandResult> => {
    ran.push({ argv, options });
    return { code: 0, stdout: "", stderr: "", timedOut: false, ...result };
  };
  return { git: new Git({ run, repoDir: "/repo" } as Partial<ReleaseDeps> as ReleaseDeps), ran };
}

describe("the release's git", () => {
  it("runs in the main checkout or where asked, with a five-minute limit and the given environment", async () => {
    const { git: repo, ran } = git({ stdout: "abc\n" });
    expect(await repo.run(["rev-parse", "HEAD"])).toBe("abc");
    await repo.run(["commit"], "/tree", { GIT_AUTHOR_NAME: "lane" });
    await repo.succeeds(["diff", "--quiet"]);
    expect(ran).toEqual([
      { argv: ["git", "rev-parse", "HEAD"], options: { cwd: "/repo", timeoutMs: 300_000 } },
      { argv: ["git", "commit"], options: { cwd: "/tree", timeoutMs: 300_000, env: { GIT_AUTHOR_NAME: "lane" } } },
      { argv: ["git", "diff", "--quiet"], options: { cwd: "/repo", timeoutMs: 300_000 } },
    ]);
  });

  it("stops on a command that failed, naming it and what it said; `succeeds` only answers", async () => {
    const { git: repo } = git({ code: 1, stderr: "rejected: non-fast-forward" });
    await expect(repo.run(["push", "origin"])).rejects.toThrow("git exited 1: rejected: non-fast-forward");
    expect(await repo.succeeds(["push", "origin"])).toBe(false);
  });

  it.each([
    ["the tag object first, as git lists them", ["object\trefs/tags/mobile-ios-2.0", "commit\trefs/tags/mobile-ios-2.0^{}"]],
    ["the commit first", ["commit\trefs/tags/mobile-ios-2.0^{}", "object\trefs/tags/mobile-ios-2.0"]],
  ])("reads an annotated tag as the commit it points at: %s", async (_, lines) => {
    const { git: repo } = git({ stdout: [...lines, "light\trefs/tags/mobile-android-2.0", "stray"].join("\n") });
    expect(await repo.remoteTags()).toEqual(new Map([["mobile-ios-2.0", "commit"], ["mobile-android-2.0", "light"]]));
  });

  it("finds no tags where the remote has none", async () => {
    expect(await git().git.remoteTags()).toEqual(new Map());
  });
});

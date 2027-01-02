import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommandResult } from "../../src/host/exec.js";
import { buildMobile, type MobileSources } from "../../src/mobile/build.js";
import { fetchMobileTags, mobileTagSha, unreleasedCommits } from "../../src/mobile/git.js";
import { allPlatformsNetworkFailed, emptyMobileState, plannedVersion } from "../../src/mobile/model.js";
import { createLiveMobilePage } from "../../src/mobile/production.js";
import { checkRepository } from "../../src/mobile/repository.js";
import { mobileSources } from "../../src/mobile/sources.js";
import type { StoreState } from "../../src/mobile/stores.js";
import { KINOWO, LANGUAGES } from "../kinowo.js";
import { NOW, networkDown, upToDate } from "./states.js";

afterEach(() => vi.restoreAllMocks());

const said = (stdout = "", code = 0, stderr = ""): CommandResult => ({ code, stdout, stderr, timedOut: false });
const LIVE: StoreState = { error: null, liveVersion: "2.0", liveExtra: null, pending: null };
const SHA = "0123456789abcdef".repeat(2);

/** Sources whose git answers each command line with `git`, both stores saying `store`. */
function sources(store: StoreState, git: (line: string) => CommandResult = () => said("", 1), over: Partial<MobileSources> = {}): MobileSources {
  return { run: async (argv) => git(argv.join(" ")), repoDir: "/repo", ios: async () => store, android: async () => store, now: () => NOW, languages: ["pl"], appRoot: "", sharedPaths: [], ...over };
}

describe("building the page", () => {
  it("has no blockers when the checkout is taken as complete and both stores answered", async () => {
    expect(await buildMobile(sources(LIVE))).not.toHaveProperty("blockers");
  });

  it("blocks a release for a store that is not set up, not for one that merely failed to answer", async () => {
    const built = await buildMobile(sources({ error: "offline", networkError: true }, undefined, { android: async () => ({ error: "no app yet", networkError: false, unavailable: true }) }));
    expect(built.blockers).toEqual(["Android: no app yet"]);
  });

  it("offers the unlock for a locked vault", async () => {
    const built = await buildMobile(sources({ error: "locked", networkError: false, vaultLocked: true }));
    expect(built.platforms[0]).toMatchObject({ fetchFailed: true, vaultLocked: true });
  });

  it("asks git nothing where there is no checkout", async () => {
    const asked: string[] = [];
    const built = await buildMobile(sources(LIVE, (line) => (asked.push(line), said()), { repository: async () => ({ readable: false, problems: ["there is no checkout at /repo"] }) }));
    expect(asked).toEqual([]);
    expect(built.platforms[0]).toMatchObject({ liveVersion: "2.0", commits: null, error: null });
  });

  it("names the tag it could not use by a short sha", async () => {
    const built = await buildMobile(sources(LIVE, (line) => (line.includes("rev-parse") ? said(`${SHA}\n`) : said("", 1))));
    expect(built.platforms[0]).toMatchObject({ error: "mobile-ios-2.0 tags 0123456789, which isn't reachable from HEAD — probably built from a branch never merged back" });
  });

  it("shows no error for a platform whose release commit it found", async () => {
    const built = await buildMobile(sources(LIVE, (line) => (line.includes("--grep") ? said(`${SHA}\n`) : said("", line.includes("rev-parse") ? 1 : 0))));
    expect(built.platforms[0]).toMatchObject({ baseline: SHA, commits: [], error: null });
  });

  it("marks nothing as carried by a submitted build when the live one's commit is unknown", async () => {
    const pending: StoreState = { ...LIVE, liveVersion: null, pending: { version: "2.1", state: "draft" } };
    const built = await buildMobile(sources(pending, (line) => (line.includes("--grep") ? said(`${SHA}\n`) : said("", 1))));
    expect(built.platforms[0]).toMatchObject({ submitted: { commit: SHA, includes: [] } });
  });
});

describe("git for the page", () => {
  it("says why the tags could not be fetched, and nothing when they were", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: string) => void logged.push(line));
    expect(await fetchMobileTags(async () => said(), "/repo")).toBe(true);
    expect(logged).toEqual([]);
    expect(await fetchMobileTags(async () => said("", 128, "no route to host\n"), "/repo")).toBe(false);
    expect(logged).toEqual(["mobile dashboard: could not fetch mobile-* tags (no route to host); using local tags"]);
  });

  it("looks up no tag for a version it does not have", async () => {
    const run = vi.fn<MobileSources["run"]>(async () => said(SHA));
    expect(await mobileTagSha(run, "/repo", "ios", null)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("takes no commit from a git that failed, whatever it printed", async () => {
    expect(await mobileTagSha(async () => said(SHA, 128), "/repo", "ios", "2.0")).toBeNull();
  });

  it("keeps a subject whole even when it holds the field separator", async () => {
    const [commit] = (await unreleasedCommits(async () => said("sha\x1fs\x1f2027-01-01\x1fa\x1fb\n"), "/repo", "base", [])) ?? [];
    expect(commit?.subject).toBe("a\x1fb");
  });
});

describe("what the page's state says", () => {
  const plan = (line: string) => plannedVersion({ mode: "plan", startedAt: NOW, done: true, exit: 0, lines: [line] });

  it("reads a planned version of any number of digits", () => {
    expect([plan("→ 12.0.1: x"), plan("→ 2.10.1: x")]).toEqual(["12.0.1", "2.10.1"]);
  });

  it("counts a network outage only when every platform failed of it", () => {
    const refused = { name: "iOS", fetchFailed: true as const, error: "401", networkError: false };
    expect(allPlatformsNetworkFailed({ platforms: [networkDown("iOS"), upToDate("Android")] })).toBe(false);
    expect(allPlatformsNetworkFailed({ platforms: [refused] })).toBe(false);
  });

  it("starts with no platforms", () => {
    expect(emptyMobileState({ languages: [], appRoot: "" }).platforms).toEqual([]);
  });
});

describe("the checkout a release starts from", () => {
  const check = (remote: CommandResult, githubRepo = "me/app") => checkRepository(async () => remote, () => true, { repoDir: "/repo", appRoot: "", githubRepo });
  const refused = { readable: true, problems: ["/repo has no origin remote on github.com/me/app"] };

  it.each([
    ["git failed", said("git@github.com:me/app.git", 2)],
    ["it is on another host", said("git@example.test:me/app.git")],
    ["it is another repository", said("git@github.com:me/other.git")],
  ])("refuses an origin when %s", async (_, remote) => {
    expect(await check(remote)).toEqual(refused);
  });

  it("accepts a repository whose name has .git inside it", async () => {
    expect(await check(said("git@github.com:me/me.github.io.git\n"), "me/me.github.io")).toEqual({ readable: true, problems: [] });
  });

  it("is no checkout when the directory has no .git", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plain-"));
    const built = await mobileSources({ ...KINOWO, repoDir: dir }, async () => said(), async () => ({ status: 200, headers: new Headers(), body: "" })).repository?.();
    rmSync(dir, { recursive: true, force: true });
    expect(built).toEqual({ readable: false, problems: [`there is no checkout at ${dir}`] });
  });
});

describe("the production wiring", () => {
  const http = async () => ({ status: 200, headers: new Headers(), body: "" });

  it("builds from the product's checkout, paths and languages", () => {
    const run = async () => said();
    expect(mobileSources({ ...KINOWO, sharedPaths: ["shared"] }, run, http)).toMatchObject({ run, repoDir: "/repo", appRoot: "", sharedPaths: ["shared"], languages: LANGUAGES });
  });

  it("reads the checkout on disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "checkout-"));
    mkdirSync(join(dir, ".git"));
    const built = await mobileSources({ ...KINOWO, repoDir: dir }, async () => said(), http).repository?.();
    rmSync(dir, { recursive: true, force: true });
    expect(built?.readable).toBe(true);
  });

  it("serves the product's page, empty until it has built", () => {
    const page = createLiveMobilePage({ project: KINOWO, wake: { onWake: () => {} }, run: async () => said(), http });
    expect(page.name).toBe("mobile");
    expect(page.store.get().state).toMatchObject({ ready: false, languages: LANGUAGES });
  });
});

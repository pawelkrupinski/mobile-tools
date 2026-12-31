/** A product still being set up, whose apps live in a folder of a repository they share. */
import Fastify from "fastify";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ascApi, iosAppId, playClient } from "../../src/app-stores/clients.js";
import { vaultSecrets } from "../../src/app-stores/vault.js";
import { conventionalSecretNames, type MobileProject } from "../../src/config.js";
import { createCommandRunner, type CommandResult, type Executor } from "../../src/host/exec.js";
import { nodeFiles } from "../../src/host/files.js";
import { checkedHttp } from "../../src/host/http.js";
import { buildMobile } from "../../src/mobile/build.js";
import { MobileLive } from "../../src/mobile/live.js";
import type { MobileState } from "../../src/mobile/model.js";
import { createMobilePage } from "../../src/mobile/page.js";
import { ReleaseRuns } from "../../src/mobile/release-run.js";
import { checkRepository } from "../../src/mobile/repository.js";
import { androidReleaseState, iosReleaseState, type StoreState } from "../../src/mobile/stores.js";
import { renderMobile } from "../../src/mobile/view.js";
import { notesFrom } from "../../src/mobile-release/notes.js";
import { release, type ReleaseDeps } from "../../src/mobile-release/release.js";
import { FakeAsc, FakePlay, fixtureJson, noSleep } from "../mobile-release/fakes.js";
import { TempRepo } from "../mobile/repo.js";

const PROJECT: MobileProject = {
  slug: "acme",
  repoDir: "/repo",
  githubRepo: "acme/dashboard",
  appRoot: "mobile/",
  sharedPaths: ["mobile/contract/strings"],
  ios: { bundleId: "io.acme.mobile", privacyPolicyUrls: {} },
  androidPackage: "io.acme.mobile",
  genericNotes: { en: "Fixes.", pt: "Correções." },
  vault: { namespace: "acme", names: conventionalSecretNames({ stores: "ACME_MOBILE_", signing: "ACME_MOBILE" }) },
  gradleEnvPrefix: "ACME",
  stateDir: "/state",
  javaHomes: () => [],
};
const realGit: Executor = createCommandRunner().run;
const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "", timedOut: false });
const answering = (result: Partial<CommandResult>): Executor => async () => ({ ...ok(), ...result });

let repo: TempRepo;
beforeEach(() => {
  repo = new TempRepo();
});
afterEach(() => repo.cleanup());

const checkout = () => ({ repoDir: repo.root, appRoot: "mobile/", githubRepo: "acme/dashboard" });
const exists = (path: string) => nodeFiles.exists(path);

describe("what the checkout lacks", () => {
  it("names a missing checkout", async () => {
    expect(await checkRepository(realGit, exists, { ...checkout(), repoDir: "/nowhere" })).toEqual({ readable: false, problems: ["there is no checkout at /nowhere"] });
  });

  it("names each missing app part and the missing remote, then nothing once all are there", async () => {
    repo.commit("README.md", "init");
    expect((await checkRepository(realGit, exists, checkout())).problems).toEqual([
      `mobile/ios/ is missing from ${repo.root}`,
      `mobile/android/ is missing from ${repo.root}`,
      `mobile/mobile-version.txt is missing from ${repo.root}`,
      `${repo.root} has no origin remote on github.com/acme/dashboard`,
    ]);
    for (const path of ["mobile/ios/a", "mobile/android/a", "mobile/mobile-version.txt"]) repo.commit(path, path);
    repo.git("remote", "add", "origin", "git@github.com:acme/dashboard.git");
    expect((await checkRepository(realGit, exists, checkout())).problems).toEqual([]);
  });
});

describe("what a store lacks", () => {
  const http = checkedHttp(async () => ({ status: 404, headers: new Headers(), body: "{}" }));

  it("says not configured for a key the vault does not hold, or no vault at all", async () => {
    for (const stderr of ["Error: not found", "spawn /x/secrets ENOENT"]) {
      const secrets = vaultSecrets(answering({ code: 1, stderr }), "acme").get;
      const state = await iosReleaseState(ascApi(secrets, PROJECT.vault.names, http).get, PROJECT.ios, noSleep);
      expect(state).toMatchObject({ unavailable: true, networkError: false });
      expect(state.error).toContain("not configured: could not read ACME_MOBILE_APP_STORE_KEY_ID");
    }
  });

  it("looks the iOS app up by bundle id, and says when there is none", async () => {
    const lookup = "GET /v1/apps?filter[bundleId]=io.acme.mobile";
    const found = new FakeAsc({ [lookup]: { data: [{ id: "1", attributes: { bundleId: "io.acme.mobile.beta" } }, { id: "2", attributes: { bundleId: "io.acme.mobile" } }] } });
    expect(await iosAppId(found, PROJECT.ios)).toBe("2");
    const none = new FakeAsc({ [lookup]: { data: [] } });
    expect(await iosReleaseState(none.get, PROJECT.ios, noSleep)).toEqual({ error: "App Store Connect has no app with bundle id io.acme.mobile yet", networkError: false, unavailable: true });
  });

  it("reads Play's 404 as no app under that package yet", async () => {
    const play = { ...playClient(async () => "", { packageName: "io.acme.mobile", serviceAccountName: "X" }, http), token: async () => "t" };
    expect(await androidReleaseState(play, noSleep)).toMatchObject({ unavailable: true, error: "Google Play has no app under this package name yet" });
  });
});

const live = (version: string): StoreState => ({ error: null, liveVersion: version, liveExtra: null, pending: null });
const missing: StoreState = { error: "Google Play has no app under this package name yet", networkError: false, unavailable: true };

const build = (ios: StoreState, android: StoreState, repoDir = repo.root) =>
  buildMobile({
    run: realGit, repoDir, ios: async () => ios, android: async () => android, now: () => 1_790_000_000_000,
    languages: ["en", "pt"], appRoot: PROJECT.appRoot, sharedPaths: PROJECT.sharedPaths,
    repository: () => checkRepository(realGit, exists, { ...PROJECT, repoDir }),
  });

describe("apps inside a shared repository", () => {
  it("counts only commits touching that app or what both bundle", async () => {
    repo.commit("mobile/ios/a.swift", "Release mobile 1.0.0");
    repo.commit("mobile/android/a.kt", "android only");
    repo.commit("mobile/contract/strings/en.json", "a new string");
    repo.commit("dashboard-svelte/app.ts", "web only");
    repo.commit("mobile/README.md", "docs only");
    const [ios] = (await build(live("1.0.0"), live("1.0.0"))).platforms;
    expect(ios && !ios.fetchFailed && ios.commits?.map((commit) => commit.subject)).toEqual(["a new string"]);
  });

  it("blocks a release with every reason, and keeps both platforms on the page", async () => {
    const state = await build(live("1.0.0"), missing, "/nowhere");
    expect(state.blockers).toEqual(["there is no checkout at /nowhere", "Android: Google Play has no app under this package name yet"]);
    const out = renderMobile(state, 1_790_000_000_000).__raw;
    expect(out).toContain("data-action=release-plan disabled>");
    expect(out).toContain("A release cannot start: <div>there is no checkout at /nowhere</div>");
    expect(out).toContain("<h2>Android</h2><div class=note>Google Play has no app under this package name yet</div>");
    expect(out).toContain("<h2>iOS</h2>");
    expect(out).toContain("what's in <code>mobile/ios/</code>");
    expect(out).not.toContain("class=err");
  });

  it("refuses the release route too, and takes notes only in the product's languages", async () => {
    const state: MobileState = await build(missing, missing);
    const liveState = new MobileLive({ build: async () => state, now: () => 0, restart: () => {}, shape: { languages: ["en"], appRoot: "" } });
    const spawned: unknown[] = [];
    const releases = new ReleaseRuns({
      script: "/repo/mobile/scripts/mobile-ship.sh", cwd: "/repo", env: {}, stateDir: "/state", languages: ["en", "pt"],
      secrets: { bin: "/bin/secrets", namespace: "acme", names: [] },
      processes: { spawn: (argv) => (spawned.push(argv), 1), alive: () => false },
      files: { readTextOrNull: () => null, writeText: () => {}, ensureDir: () => {}, removeFile: () => {}, removeTree: () => {}, openAppend: () => 0, closeAppend: () => {} },
      now: () => 0, publish: () => {}, blockers: () => state.blockers ?? [],
    });
    const app = Fastify();
    createMobilePage({ onWake: () => {} }, liveState, async () => {}, releases).routes?.(app);
    const reply = await app.inject({ method: "POST", url: "/mobile/release", payload: { mode: "plan" } });
    expect(reply.statusCode).toBe(409);
    expect(reply.json().error).toContain("mobile/ios/ is missing");
    expect(spawned).toEqual([]);
    await app.close();
  });
});

describe("the lane over apps in a folder", () => {
  const MAIN = "1".repeat(40);

  function lane(bumpTouched: string) {
    const ran: { line: string; cwd: string | undefined }[] = [];
    const work = mkdtempSync(join(tmpdir(), "acme-ship-"));
    const deps: ReleaseDeps = {
      project: PROJECT,
      asc: new FakeAsc({
        "GET /v1/apps?filter[bundleId]=io.acme.mobile": { data: [{ id: "7", attributes: { bundleId: "io.acme.mobile" } }] },
        "GET /v1/apps/7/appStoreVersions?filter[platform]=IOS&limit=50": fixtureJson("asc-app-store-versions.json"),
      }),
      play: new FakePlay({ "POST /edits": { id: "e" }, "GET /edits/e/tracks": fixtureJson("play-tracks.json"), "DELETE /edits/e": null }),
      run: async (argv, options) => {
        const line = argv.join(" ");
        ran.push({ line, cwd: options.cwd });
        if (line === "git rev-parse origin/main") return ok(MAIN);
        if (line.startsWith("git show")) return ok("2.0.9\n");
        if (line === "git diff --name-only HEAD~1 HEAD") return ok(bumpTouched);
        if (line === "git rev-parse HEAD") return ok(MAIN);
        if (line === "git ls-remote origin refs/heads/main") return ok(`${MAIN}\trefs/heads/main`);
        if (line.includes("ios-release.sh")) return { ...ok(), code: 1, stderr: "stop here" };
        return ok();
      },
      sleep: noSleep, log: () => {}, nowSeconds: () => 1, secrets: async () => "", repoDir: "/repo", workDir: work,
      files: { ...nodeFiles, exists: () => false },
      processes: { pid: process.pid, alive: () => false },
    };
    const options = { dryRun: false, force: false, notes: notesFrom(new Map(), PROJECT.genericNotes), overwriteNotes: false, only: "ios" as const };
    return { ran, work, run: () => release(deps, options) };
  }

  it("reads the version file, diffs the app paths and runs the scripts in the apps' folder", async () => {
    const { ran, work, run } = lane("mobile/mobile-version.txt");
    await expect(run()).rejects.toThrow("stop here");
    const lines = ran.map((command) => command.line);
    expect(lines).toContain(`git show ${MAIN}:mobile/mobile-version.txt`);
    const worktree = join(work, "acme-mobile-release-2.0.10");
    expect(ran.find((command) => command.line.startsWith(join(worktree, "mobile/scripts/mobile-release.sh")))?.cwd).toBe(join(worktree, "mobile/"));
    expect(ran.find((command) => command.line === join(worktree, "mobile/scripts/ios-release.sh"))?.cwd).toBe(join(worktree, "mobile/"));
    rmSync(work, { recursive: true, force: true });
  });

  it("refuses to push a bump that touched anything outside the apps' folder", async () => {
    const { ran, work, run } = lane("mobile/mobile-version.txt\npackage.json");
    await expect(run()).rejects.toThrow("the version bump touched package.json, outside mobile/; nothing was pushed");
    expect(ran.some((command) => command.line.startsWith("git push"))).toBe(false);
    rmSync(work, { recursive: true, force: true });
  });
});

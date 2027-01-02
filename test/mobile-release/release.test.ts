import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { processAlive, type CommandOptions, type CommandResult, type Executor } from "../../src/host/exec.js";
import { nodeFiles } from "../../src/host/files.js";
import { buildChoices, buildFailureMessage, describeInspection, lockState, lockVersion, type Inspection } from "../../src/mobile-release/release.js";
import { fetchFailed } from "../mobile/errors.js";
import { TempRepo } from "../mobile/repo.js";
import { ascVersions, FakeAsc, FakePlay, fakeVault, fixture, fixtureJson, noSleep, signingFilesIn } from "./fakes.js";
import { KINOWO, notesFrom, release, type ReleaseDeps } from "../kinowo.js";

const APP = "6792566321";
const MAIN_SHA = "1".repeat(40);
const BUMP_SHA = "2".repeat(40);
const TAG_SHA = "3".repeat(40);
const BUILD = "e352007c-db06-4c71-9d33-a9a5aab21183";
const NOW = 1_790_500_000;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mobile-ship-"));
  mkdirSync(join(dir, "repo", "android"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** What the keystore and Play key files held while Gradle ran (they are gone once the release ends). */
const signingFiles: Record<string, string> = {};

const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "", timedOut: false });

interface Ran {
  readonly argv: readonly string[];
  readonly options: CommandOptions;
}

/** As much output as a real Gradle build streams: every line of it reaches android.log, in order. */
const GRADLE_OUTPUT = Array.from({ length: 3_000 }, (_, i) => `> Task :app:step${i}`);

/** Answers the commands a release runs; `gradleExit` fails the Android build. */
function executor(events: string[], ran: Ran[], gradleExit = 0): Executor {
  return async (argv, options) => {
    ran.push({ argv, options });
    const line = argv.join(" ");
    events.push(`run ${line}`);
    if (line === "git rev-parse origin/main") return ok(MAIN_SHA);
    if (line === `git show ${MAIN_SHA}:mobile-version.txt`) return ok("2.0.9\n");
    if (line.startsWith("git ls-remote --tags")) return ok(`${TAG_SHA}\trefs/tags/mobile-ios-2.0.9\n${TAG_SHA}\trefs/tags/mobile-android-2.0.9\n`);
    if (line.startsWith("git diff --quiet")) return { ...ok(), code: 1 }; // the app changed since 2.0.9
    if (line.startsWith("git worktree add")) mkdirSync(argv[5] as string, { recursive: true });
    if (line === "git rev-parse HEAD") return ok(BUMP_SHA);
    if (line === "git ls-remote origin refs/heads/main") return ok(`${BUMP_SHA}\trefs/heads/main`);
    if (argv[0]?.endsWith("ios-release.sh")) {
      const logDir = join(options.cwd as string, "ios", "build", "release");
      mkdirSync(logDir, { recursive: true });
      writeFileSync(join(logDir, "upload.log"), fixture("altool-upload.txt"));
      options.onLine?.("\u001b[32m✓\u001b[0m uploaded");
    }
    if (argv[0] === "./gradlew") {
      Object.assign(signingFiles, signingFilesIn(options.env ?? {}));
      for (const line of GRADLE_OUTPUT) options.onLine?.(line);
      return { ...ok(), code: gradleExit };
    }
    return ok();
  };
}

function stores(events: string[]) {
  const versions = fixtureJson("asc-app-store-versions.json");
  const asc = new FakeAsc({
    [`GET /v1/apps/${APP}/appStoreVersions?filter[platform]=IOS&limit=50`]: versions,
    [`GET /v1/builds/${BUILD}`]: fixtureJson("asc-build.json"),
    "POST /v1/appStoreVersions": { data: { id: "v10" } },
    "PATCH /v1/appStoreVersions/v10/relationships/build": null,
    "GET /v1/appStoreVersions/v10/appStoreVersionLocalizations": fixtureJson("asc-version-localizations.json"),
    [`GET /v1/apps/${APP}/appInfos?include=appInfoLocalizations`]: fixtureJson("asc-app-infos.json"),
    [`GET /v1/reviewSubmissions?filter[app]=${APP}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW`]: { data: [] },
    "POST /v1/reviewSubmissions": { data: { id: "sub" } },
    "GET /v1/reviewSubmissions/sub/items?include=appStoreVersion": { data: [] },
    "POST /v1/reviewSubmissionItems": { data: { id: "item" } },
    "PATCH /v1/reviewSubmissions/sub": null,
    "GET /v1/appStoreVersions/v10": { data: { id: "v10", attributes: { appStoreState: "WAITING_FOR_REVIEW" } } },
  }, events);
  const play = new FakePlay({
    "POST /edits": (_: unknown, hit: number) => ({ id: `edit-${hit}` }),
    "GET /edits/edit-1/tracks": fixtureJson("play-tracks.json"),
    "DELETE /edits/edit-1": null,
    "GET /edits/edit-2/tracks/internal": { track: "internal", releases: [{ name: "2.0.10", status: "completed", versionCodes: [String(NOW)] }] },
    "GET /edits/edit-2/listings": fixtureJson("play-listings.json"),
    "PUT /edits/edit-2/tracks/production": null,
    "POST /edits/edit-2:commit": { id: "edit-2" },
    "GET /edits/edit-3/tracks/production": { track: "production", releases: [{ name: "2.0.10", status: "completed", versionCodes: [String(NOW)] }] },
    "DELETE /edits/edit-3": null,
  }, events);
  return { asc, play };
}

function deps(events: string[], ran: Ran[], gradleExit = 0): ReleaseDeps & { asc: FakeAsc; play: FakePlay; lines: string[] } {
  const lines: string[] = [];
  return {
    ...stores(events),
    run: executor(events, ran, gradleExit),
    sleep: noSleep,
    log: (line) => lines.push(line),
    lines,
    nowSeconds: () => NOW,
    secrets: fakeVault,
    repoDir: join(dir, "repo"),
    workDir: dir,
    files: nodeFiles,
    processes: { pid: process.pid, alive: processAlive },
  };
}

const options = { dryRun: false, force: false, notes: notesFrom(new Map()), overwriteNotes: false };

describe("the decisions a release makes before it builds", () => {
  it("takes over a lock whose holder is gone or unreadable, never a live one", () => {
    expect(lockState(4242, () => true)).toBe("held");
    expect(lockState(4242, () => false)).toBe("stale");
    expect(lockState(0, () => true)).toBe("stale");
    expect(lockState(Number.NaN, () => true)).toBe("stale");
  });

  it("resumes an upload from this very commit, never after a bump, and builds only the store asked for", () => {
    const tags = new Map([["mobile-ios-2.0.10", "abc"], ["mobile-android-2.0.10", "other"]]);
    expect(buildChoices({ tags }, "2.0.10", "abc")).toEqual({
      ios: { included: true, resumable: true },
      android: { included: true, resumable: false },
    });
    expect(buildChoices({ tags }, "2.0.10", null).ios.resumable).toBe(false);
    expect(buildChoices({ tags }, "2.0.10", "abc", "android")).toEqual({
      ios: { included: false, resumable: true },
      android: { included: true, resumable: false },
    });
  });

  it("names what failed, and where the worktree and logs are", () => {
    expect(buildFailureMessage(["[ios] boom", "[android] bang"], "/w", "/l")).toBe(
      "build failed, nothing submitted or promoted (worktree kept at /w, logs in /l):\n  [ios] boom\n  [android] bang",
    );
  });
});

describe("release", () => {
  it("--dry-run prints the plan and changes nothing", async () => {
    const events: string[] = [];
    const ran: Ran[] = [];
    const d = deps(events, ran);
    await release(d, { ...options, dryRun: true });
    expect(d.lines.join("\n")).toContain("→ 2.0.10: 2.0.9 is the newest release on either store; bumping both to 2.0.10 (main will be bumped to 2.0.10)");
    expect(d.lines.join("\n")).toContain("iOS      archive + upload → create App Store version 2.0.10 → submit for review");
    expect(ran.map((r) => r.argv.join(" ")).filter((line) => /worktree|push|gradlew|release\.sh/.test(line))).toEqual([]);
    expect(d.asc.writes()).toEqual([]);
    expect(d.play.writes().map((call) => call.method)).toEqual(["POST", "DELETE"]); // the read-only edit
  });

  describe("another commit landing on main right after the bump's push", () => {
    const LATER_SHA = "c".repeat(40);
    /** main is at LATER_SHA by the time it is read back; the bump is (or is not) its ancestor. */
    function movedOn(d: ReturnType<typeof deps>, bumpIsAncestor: boolean): ReleaseDeps {
      return {
        ...d,
        run: async (argv, runOptions) => {
          const line = argv.join(" ");
          if (line === "git ls-remote origin refs/heads/main") return ok(`${LATER_SHA}\trefs/heads/main`);
          if (line.startsWith("git merge-base --is-ancestor")) return { ...ok(), code: bumpIsAncestor ? 0 : 1 };
          return d.run(argv, runOptions);
        },
      };
    }

    it("still releases: the bump is on main, below the newer commit", async () => {
      const ran: Ran[] = [];
      const d = deps([], ran);
      await release(movedOn(d, true), options);
      expect(ran.some((r) => r.argv[0] === "./gradlew")).toBe(true);
    });

    it("refuses when the bump is not on main at all", async () => {
      const d = deps([], []);
      await expect(release(movedOn(d, false), options)).rejects.toThrow(`pushed ${BUMP_SHA} but origin/main is ${LATER_SHA}`);
    });
  });

  it("bumps main, builds both from the bump commit, submits iOS before promoting Android", async () => {
    const events: string[] = [];
    const ran: Ran[] = [];
    const d = deps(events, ran);
    await release(d, options);

    const push = ran.find((r) => r.argv[1] === "push");
    expect(push?.argv).toEqual(["git", "push", "--quiet", "origin", "HEAD:refs/heads/main"]);
    expect(push?.options.env).toEqual({ PREPUSH_SKIP: "ios" });

    const gradle = ran.find((r) => r.argv[0] === "./gradlew");
    // Signing comes from the vault: passwords as env, the keystore and Play key as private temp
    // files that exist only while Gradle runs.
    expect(gradle?.options.env).toMatchObject({
      KINOWO_VERSION_CODE: String(NOW),
      KINOWO_RELEASE_STORE_PASSWORD: "sp",
      KINOWO_RELEASE_KEY_ALIAS: "ka",
      KINOWO_RELEASE_KEY_PASSWORD: "kp",
    });
    expect(signingFiles).toEqual({
      KINOWO_RELEASE_STORE_FILE: "JKS-BYTES mode=600",
      KINOWO_PLAY_CREDENTIALS_FILE: '{"client_email":"claude@kinowo"} mode=600',
    });
    expect(existsSync(gradle?.options.env?.["KINOWO_RELEASE_STORE_FILE"] ?? "")).toBe(false);
    expect(existsSync(gradle?.options.env?.["KINOWO_PLAY_CREDENTIALS_FILE"] ?? "")).toBe(false);
    expect(ran.find((r) => r.argv[0]?.endsWith("tag-mobile-release.sh"))?.argv.slice(1)).toEqual(["android", "2.0.10", BUMP_SHA]);

    const at = (needle: string) => events.findIndex((event) => event.includes(needle));
    expect(at("mobile-release.sh")).toBeLessThan(at("push"));
    expect(at("push")).toBeLessThan(at("ios-release.sh"));
    expect(at("push")).toBeLessThan(at("./gradlew"));
    expect(at("PATCH /v1/reviewSubmissions/sub")).toBeLessThan(at("PUT /edits/edit-2/tracks/production"));
    expect(events.at(-1)).toContain("git worktree remove --force");
    expect(d.lines.at(-1)).toBe(`released 2.0.10 to both stores from ${BUMP_SHA.slice(0, 9)}`);
  });

  describe("a caller's checkout with uncommitted, untracked and unpushed work", () => {
    // Through TempRepo, which runs under setup.ts's isolated git environment (its identity, unsigned commits).
    const git = (cwd: string, ...args: string[]): string => new TempRepo(cwd).git(...args);

    /** A real origin and a real caller clone, dirtied three ways; the release runs over REAL git, the rest stubbed. */
    function dirtyCaller() {
      const origin = join(dir, "origin.git");
      const caller = join(dir, "repo");
      const seed = join(dir, "seed");
      git(dir, "init", "--quiet", "--bare", "-b", "main", origin);
      git(dir, "clone", "--quiet", origin, seed);
      writeFileSync(join(seed, "mobile-version.txt"), "2.0.9\n");
      writeFileSync(join(seed, "tracked.txt"), "origin\n");
      git(seed, "add", ".");
      git(seed, "commit", "--quiet", "-m", "main");
      git(seed, "push", "--quiet", "origin", "HEAD:main");
      const mainSha = git(seed, "rev-parse", "HEAD");
      rmSync(caller, { recursive: true, force: true }); // the fixture's empty android/ dir
      git(dir, "clone", "--quiet", origin, caller);
      // dirty 1: an UNPUSHED local commit moving HEAD off origin/main; dirty 2: a tracked edit; dirty 3: an untracked file
      writeFileSync(join(caller, "mobile-version.txt"), "9.9.9\n");
      git(caller, "commit", "--quiet", "-am", "local only");
      writeFileSync(join(caller, "tracked.txt"), "dirty edit\n");
      writeFileSync(join(caller, "untracked.txt"), "stray\n");
      return { caller, mainSha };
    }

    it("builds the release from origin/main's commit in its own worktree, none of the caller's changes in it", async () => {
      const { caller, mainSha } = dirtyCaller();
      const base = deps([], []);
      const seen: Record<string, string>[] = [];
      const real: Executor = async (argv, runOptions) => {
        const line = argv.join(" ");
        const stubbed = line.startsWith("git ls-remote --tags") || line.startsWith("git diff --quiet") || line.includes("refs/tags/mobile-");
        if (argv[0] === "git" && !stubbed) return ok(git(runOptions.cwd as string, ...argv.slice(1)));
        if (argv[0] === "./gradlew") {
          const tree = join(runOptions.cwd as string, "..");
          seen.push({
            head: git(tree, "rev-parse", "HEAD"),
            status: git(tree, "status", "--porcelain"), // "?? ios/" is the stubbed iOS build's own output
            version: readFileSync(join(tree, "mobile-version.txt"), "utf8"),
            tracked: readFileSync(join(tree, "tracked.txt"), "utf8"),
            untracked: String(existsSync(join(tree, "untracked.txt"))),
          });
        }
        return base.run(argv, runOptions);
      };
      await release({ ...base, repoDir: caller, run: real }, options);
      expect(seen).toEqual([{ head: mainSha, status: "?? ios/", version: "2.0.9\n", tracked: "origin\n", untracked: "false" }]);
      expect(git(caller, "rev-parse", "HEAD")).not.toBe(mainSha);
      expect(git(caller, "status", "--porcelain")).toBe("M tracked.txt\n?? untracked.txt"); // left as it was (git() trims the leading blank)
    });
  });

  it("logs a build's output whole and in order, one write after another", async () => {
    const d = deps([], []);
    await release(d, options);
    const log = readFileSync(join(dir, "kinowo-mobile-release-2.0.10-logs", "android.log"), "utf8");
    expect(log).toBe(GRADLE_OUTPUT.map((line) => `${line}\n`).join(""));
  });

  it("says a build log could not be written, and releases all the same", async () => {
    const d = deps([], []);
    const full = { ...nodeFiles, openLog: async () => ({ append: () => Promise.reject(new Error("ENOSPC: disk full")), close: async () => {} }) };
    await release({ ...d, files: full }, options);
    expect(d.lines).toContain(`[android] could not write ${join(dir, "kinowo-mobile-release-2.0.10-logs", "android.log")}: ENOSPC: disk full`);
    expect(d.lines.at(-1)).toBe(`released 2.0.10 to both stores from ${BUMP_SHA.slice(0, 9)}`);
  });

  it("rides out a network blip while waiting for Apple to process the upload", async () => {
    const d = deps([], []);
    const build = fixtureJson("asc-build.json");
    const blipping = new FakeAsc({
      ...d.asc.routes,
      [`GET /v1/builds/${BUILD}`]: (_body: unknown, hit: number) => {
        if (hit === 1) throw fetchFailed("ECONNRESET");
        return build;
      },
    });
    await release({ ...d, asc: blipping }, options);
    expect(blipping.calls.filter((call) => call.path === `/v1/builds/${BUILD}`)).toHaveLength(2);
    expect(d.lines.at(-1)).toBe(`released 2.0.10 to both stores from ${BUMP_SHA.slice(0, 9)}`);
  });

  it("--only android builds and promotes Android and leaves the App Store alone", async () => {
    // 2026-11-11: Android 2.0.17 needed its crash fix shipped while iOS 2.0.17 was IN_REVIEW; shipping both cancelled
    // that review, and the run gave up waiting for Apple to let go of it -- Play never got the fixed build.
    const events: string[] = [];
    const ran: Ran[] = [];
    const d = deps(events, ran);
    await release(d, { ...options, only: "android" });
    expect(ran.some((r) => r.argv[0]?.endsWith("ios-release.sh"))).toBe(false);
    expect(d.asc.writes()).toEqual([]);
    expect(ran.some((r) => r.argv[0] === "./gradlew")).toBe(true);
    expect(d.play.writes().map((call) => `${call.method} ${call.path}`)).toContain("PUT /edits/edit-2/tracks/production");
    expect(d.lines.join("\n")).toContain("iOS      left as it is (--only android)");
    expect(d.lines.at(-1)).toBe(`released 2.0.10 to Google Play from ${BUMP_SHA.slice(0, 9)}`);
  });

  it("submits and promotes nothing when either build fails", async () => {
    const events: string[] = [];
    const ran: Ran[] = [];
    const d = deps(events, ran, 1);
    await expect(release(d, options)).rejects.toThrow(/build failed, nothing submitted or promoted/);
    expect(d.asc.writes()).toEqual([]);
    expect(d.play.writes().some((call) => call.method === "PUT")).toBe(false);
    expect(events.some((event) => event.includes("worktree remove"))).toBe(false); // kept for the logs
  });

  it("refuses to start while another release of the same version runs, touching nothing of its worktree", async () => {
    const events: string[] = [];
    const d = deps(events, []);
    // The other run: this very test process, alive, holding 2.0.10's lock.
    writeFileSync(join(dir, "kinowo-mobile-release-2.0.10.lock"), String(process.pid));
    await expect(release(d, options)).rejects.toThrow(/a release of 2.0.10 is already running/);
    expect(events.some((event) => event.includes("worktree"))).toBe(false);
    expect(readFileSync(join(dir, "kinowo-mobile-release-2.0.10.lock"), "utf8")).toBe(String(process.pid));
  });

  // An unreadable lock says nothing about its holder: taking it over could run one version twice at once.
  it("refuses, leaving the lock alone, when the lock cannot be read", async () => {
    const events: string[] = [];
    const removed: string[] = [];
    const d = deps(events, []);
    const lock = join(dir, "kinowo-mobile-release-2.0.10.lock");
    writeFileSync(lock, String(process.pid));
    const unreadable = { ...nodeFiles, readText: () => Promise.reject(Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" })), remove: async (path: string) => void removed.push(path) };
    await expect(release({ ...d, files: unreadable }, options)).rejects.toThrow("EACCES");
    expect(removed).toEqual([]);
    expect(events.some((event) => event.includes("worktree"))).toBe(false);
  });

  it("takes over a lock that went away between finding it and reading it", async () => {
    const d = deps([], []);
    let taken = 0;
    const vanishing = {
      ...nodeFiles,
      createExclusive: async (path: string, text: string) => ++taken > 1 && nodeFiles.createExclusive(path, text),
      readText: (path: string) => (path.endsWith(".lock") ? nodeFiles.readText(join(dir, "gone")) : nodeFiles.readText(path)),
    };
    await release({ ...d, files: vanishing }, options);
    expect(d.lines.at(-1)).toBe(`released 2.0.10 to both stores from ${BUMP_SHA.slice(0, 9)}`);
  });

  it("reports a release that went out as released, saying its lock could not be removed", async () => {
    const d = deps([], []);
    const stuck = { ...nodeFiles, remove: () => Promise.reject(new Error("EPERM: operation not permitted")) };
    await release({ ...d, files: stuck }, options);
    expect(d.lines).toContain(`released 2.0.10 to both stores from ${BUMP_SHA.slice(0, 9)}`);
    expect(d.lines.at(-1)).toBe(`could not remove the release lock ${join(dir, "kinowo-mobile-release-2.0.10.lock")}: EPERM: operation not permitted`);
  });

  // "No version list" is no answer: read as an empty one it said nothing was ever released.
  it("stops before anything is built when App Store Connect answers without a version list", async () => {
    const events: string[] = [];
    const d = deps(events, []);
    const listless = new FakeAsc({ ...d.asc.routes, [`GET /v1/apps/${APP}/appStoreVersions?filter[platform]=IOS&limit=50`]: { errors: [] } });
    await expect(release({ ...d, asc: listless }, options)).rejects.toThrow("App Store Connect answered without a list");
    expect(events.some((event) => event.includes("worktree"))).toBe(false);
  });

  it("takes over the lock of a release whose process died, and lets it go when done", async () => {
    const d = deps([], []);
    writeFileSync(join(dir, "kinowo-mobile-release-2.0.10.lock"), "999999");
    await release(d, options);
    expect(d.lines.at(-1)).toBe(`released 2.0.10 to both stores from ${BUMP_SHA.slice(0, 9)}`);
    expect(existsSync(join(dir, "kinowo-mobile-release-2.0.10.lock"))).toBe(false);
  });
});

describe("the plan as printed", () => {
  const iosState = (pending: [string, string] | null, released: string[]) => ({
    records: [],
    released,
    pending: pending ? { id: "v", versionString: pending[0], state: pending[1], createdDate: "" } : null,
  });
  const android = (released: string[], unreleased: string[]) => ({ tracks: [], released, unreleased, versionCodes: [] });
  const inspection = (over: Partial<Inspection>): Inspection => ({
    mainSha: "abcdef0123456789", onMain: "2.0.9", ios: iosState(null, ["2.0.9"]), android: android(["2.0.8"], []), tags: new Map(),
    plan: { kind: "ship", decision: { version: "2.0.10", bump: true, reason: "newer" } }, ...over,
  });

  it("says where main and both stores are, what is pending, and what will be done", () => {
    const state = inspection({ ios: iosState(["2.0.10", "REJECTED"], ["2.0.9"]), android: android(["2.0.8"], ["2.0.10", "2.0.11"]) });
    expect(describeInspection(state, undefined, "mobile/")).toEqual([
      "main        abcdef012  mobile/mobile-version.txt 2.0.9",
      "App Store   2.0.9  (pending: 2.0.10 REJECTED)",
      "Play        2.0.8  (testing tracks: 2.0.10, 2.0.11)",
      "→ 2.0.10: newer (main will be bumped to 2.0.10)",
      "  iOS      archive + upload → reuse REJECTED record 2.0.10 → submit for review",
      "  Android  build + upload to internal → promote to production",
    ]);
  });

  it("says none for a store with no release, and nothing more for an unchanged app", () => {
    const state = inspection({ ios: iosState(null, []), android: android([], []), plan: { kind: "nothing", reason: "unchanged" } });
    expect(describeInspection(state, undefined, "")).toEqual([
      "main        abcdef012  mobile-version.txt 2.0.9",
      "App Store   none",
      "Play        none",
      "→ nothing to release: unchanged",
    ]);
  });

  it("names the store a one-store release leaves alone, and does not mention a bump main already has", () => {
    const state = inspection({ plan: { kind: "ship", decision: { version: "2.0.10", bump: false, reason: "main" } } });
    expect(describeInspection(state, "ios", "").slice(3)).toEqual([
      "→ 2.0.10: main",
      "  iOS      archive + upload → create App Store version 2.0.10 → submit for review",
      "  Android  left as it is (--only ios)",
    ]);
  });

  it("leaves the App Store alone for an Android-only release", () => {
    expect(describeInspection(inspection({}), "android", "").slice(4)).toEqual([
      "  iOS      left as it is (--only android)",
      "  Android  build + upload to internal → promote to production",
    ]);
  });

  it("says why the App Store half cannot go", () => {
    const state = inspection({ ios: iosState(["2.0.10", "PENDING_DEVELOPER_RELEASE"], ["2.0.9"]) });
    expect(describeInspection(state, undefined, "")[4]).toBe("  iOS      archive + upload → BLOCKED: iOS 2.0.10 is PENDING_DEVELOPER_RELEASE -- approved but not live; release or reject it in App Store Connect first → submit for review");
  });
});

describe("what a release does with main, the stores and the worktree", () => {
  const VERSIONS = `GET /v1/apps/${APP}/appStoreVersions?filter[platform]=IOS&limit=50`;
  const gitLines = (ran: Ran[]) => ran.map((r) => r.argv.join(" ")).filter((line) => line.startsWith("git"));
  /** `base` with `answer` overriding the commands it knows. */
  const answering = (base: ReleaseDeps, answer: (line: string) => CommandResult | undefined): Executor => async (argv, runOptions) =>
    answer(argv.join(" ")) ?? base.run(argv, runOptions);

  it("reads main afresh, then asks whether each tagged commit differs from it in the apps' paths", async () => {
    const ran: Ran[] = [];
    await release(deps([], ran), { ...options, dryRun: true });
    expect(gitLines(ran)).toEqual([
      "git fetch --quiet origin main",
      "git rev-parse origin/main",
      `git show ${MAIN_SHA}:mobile-version.txt`,
      "git ls-remote --tags origin refs/tags/mobile-*",
      "git fetch --quiet --force origin refs/tags/mobile-*:refs/tags/mobile-*",
      `git diff --quiet ${TAG_SHA} ${MAIN_SHA} -- ios android mobile-version.txt`,
    ]);
  });

  it("does nothing when both stores already carry main's app code", async () => {
    const ran: Ran[] = [];
    const base = deps([], ran);
    await release({ ...base, run: answering(base, (line) => (line.startsWith("git diff --quiet") ? ok() : undefined)) }, options);
    expect(base.lines.at(-1)).toBe("→ nothing to release: both stores already carry main's app code (iOS 2.0.9, Android 2.0.9)");
    expect(ran.filter((r) => /worktree|push|gradlew/.test(r.argv.join(" ")))).toEqual([]);
  });

  it("stops before building over an approved App Store version, unless only Google Play is released", async () => {
    const approved = ascVersions(["v9", "2.0.10", "PENDING_DEVELOPER_RELEASE", "2027-01-01"], ["v8", "2.0.9", "READY_FOR_SALE", "2026-12-01"]);
    const ran: Ran[] = [];
    const base = deps([], ran);
    const blocked = { ...base, asc: new FakeAsc({ ...base.asc.routes, [VERSIONS]: approved }) };
    await expect(release(blocked, options)).rejects.toThrow("approved but not live");
    expect(ran.some((r) => r.argv.includes("worktree"))).toBe(false);
    const other = deps([], []);
    await release({ ...other, asc: new FakeAsc({ ...other.asc.routes, [VERSIONS]: approved }) }, { ...options, only: "android" });
    expect(other.lines.at(-1)).toMatch(/^released .* to Google Play from /);
  });

  it("removes a worktree left by an earlier run before adding its own", async () => {
    const ran: Ran[] = [];
    const worktree = join(dir, `${KINOWO.slug}-mobile-release-2.0.10`);
    mkdirSync(worktree);
    await release(deps([], ran), options);
    expect(gitLines(ran).filter((line) => line.startsWith("git worktree"))).toEqual([
      `git worktree remove --force ${worktree}`,
      `git worktree add --quiet --detach ${worktree} ${MAIN_SHA}`,
      `git worktree remove --force ${worktree}`,
    ]);
  });

  it("adds its worktree straight away when none is left", async () => {
    const ran: Ran[] = [];
    await release(deps([], ran), options);
    expect(gitLines(ran).filter((line) => line.startsWith("git worktree remove"))).toHaveLength(1);
  });

  it("bumps nothing when main is already at the version: it builds main's commit", async () => {
    const ran: Ran[] = [];
    const base = deps([], ran);
    await release({ ...base, run: answering(base, (line) => (line === `git show ${MAIN_SHA}:mobile-version.txt` ? ok("2.0.10\n") : undefined)) }, options);
    expect(ran.some((r) => r.argv[0]?.endsWith("/mobile-release.sh") || r.argv[1] === "push")).toBe(false);
    expect(base.lines.at(-1)).toBe(`released 2.0.10 to both stores from ${MAIN_SHA.slice(0, 9)}`);
  });

  it("reuses the upload already built from main's own commit when main needs no bump", async () => {
    const ran: Ran[] = [];
    const base = deps([], ran);
    const tags = ok(`${MAIN_SHA}\trefs/tags/mobile-ios-2.0.10\n`);
    const asc = new FakeAsc({
      ...base.asc.routes,
      [`GET /v1/builds?filter[app]=${APP}&filter[preReleaseVersion.version]=2.0.10&sort=-uploadedDate&limit=10`]: { data: [{ id: BUILD, attributes: {} }] },
    });
    const run = answering(base, (line) => {
      if (line === `git show ${MAIN_SHA}:mobile-version.txt`) return ok("2.0.10\n");
      return line.startsWith("git ls-remote --tags") ? tags : undefined;
    });
    await release({ ...base, asc, run }, { ...options, only: "ios" });
    expect(ran.some((r) => r.argv[0]?.endsWith("ios-release.sh"))).toBe(false);
    expect(base.lines).toContain(`[ios] resuming with already-uploaded build ${BUILD}`);
  });

  it("--only ios builds and submits for the App Store and leaves Google Play alone", async () => {
    const ran: Ran[] = [];
    const base = deps([], ran);
    await release(base, { ...options, only: "ios" });
    expect(ran.some((r) => r.argv[0] === "./gradlew")).toBe(false);
    expect(base.play.writes().map((call) => call.method)).toEqual(["POST", "DELETE"]); // the read-only edit
    expect(base.lines.at(-1)).toBe(`released 2.0.10 to the App Store from ${BUMP_SHA.slice(0, 9)}`);
  });

  it("names the store's half in front of each line of its submission and promotion", async () => {
    const base = deps([], []);
    await release(base, options);
    expect(base.lines).toContain(`[ios] build ${BUILD} VALID`);
    expect(base.lines).toContain(`[android] committed production 2.0.10 / ${NOW}`);
  });

  it("names only the build that failed", async () => {
    const base = deps([], [], 1);
    const logs = join(dir, `${KINOWO.slug}-mobile-release-2.0.10-logs`);
    await expect(release(base, options)).rejects.toThrow(
      new RegExp(`logs in ${logs}\\):\\n  \\[android\\] \\./gradlew exited 1 -- full log: ${join(logs, "android.log")}$`),
    );
  });

  it("gives up on a lock it can neither take nor find, after two tries", async () => {
    let tries = 0;
    const gone = { ...nodeFiles, createExclusive: async () => (++tries, false), readText: () => nodeFiles.readText(join(dir, "gone")) };
    const lock = join(dir, `${KINOWO.slug}-mobile-release-2.0.10.lock`);
    const held = { project: KINOWO, workDir: dir, files: gone, processes: { pid: 1, alive: () => false } };
    await expect(lockVersion(held, "2.0.10")).rejects.toThrow(`could not take the release lock ${lock}`);
    expect(tries).toBe(2);
  });
});

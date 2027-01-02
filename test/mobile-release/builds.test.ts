import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { conventionalSecretNames, type MobileProject } from "../../src/config.js";
import type { CommandOptions, CommandResult } from "../../src/host/exec.js";
import { nodeFiles, type WorkFiles } from "../../src/host/files.js";
import { buildAndroid, buildIos, bumpMain } from "../../src/mobile-release/builds.js";
import { Git, type ReleaseDeps } from "../../src/mobile-release/deps.js";
import { FakeAsc, FakePlay, fixture, noSleep } from "./fakes.js";

const PROJECT: MobileProject = {
  slug: "app",
  repoDir: "/repo",
  githubRepo: "owner/repo",
  appRoot: "mobile/",
  sharedPaths: [],
  ios: { bundleId: "dev.example.App", privacyPolicyUrls: {} },
  androidPackage: "dev.example.app",
  genericNotes: { en: "Fixes." },
  vault: { namespace: "app", names: conventionalSecretNames({ stores: "", signing: "APP" }) },
  gradleEnvPrefix: "APP",
  stateDir: "/state",
  javaHomes: () => [],
};

let dir: string;
let tree: string;
let apps: string;
let logs: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "builds-"));
  tree = join(dir, "tree");
  apps = join(tree, "mobile/");
  logs = join(dir, "logs");
  mkdirSync(join(apps, "android"), { recursive: true });
  mkdirSync(logs);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const result = (code = 0, stdout = "", stderr = ""): CommandResult => ({ code, stdout, stderr, timedOut: false });

interface Ran {
  readonly argv: readonly string[];
  readonly options: CommandOptions;
}

/** Release deps whose commands answer from `answer` (success with nothing said, when it has nothing to say). */
function fake(answer: (line: string, options: CommandOptions) => CommandResult | void = () => {}, files: WorkFiles = nodeFiles) {
  const ran: Ran[] = [];
  const said: string[] = [];
  const deps: ReleaseDeps = {
    project: PROJECT,
    asc: new FakeAsc({}),
    play: new FakePlay({}),
    run: async (argv, options) => {
      ran.push({ argv, options });
      return answer(argv.join(" "), options) ?? result();
    },
    sleep: noSleep,
    log: (line) => said.push(line),
    nowSeconds: () => 0,
    secrets: async (name) => name, // a vault that holds every name
    repoDir: join(dir, "repo"),
    workDir: dir,
    files,
    processes: { pid: 1, alive: () => false },
  };
  return { deps, ran, said, git: new Git(deps), lines: () => ran.map((r) => r.argv.join(" ")) };
}

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

/** What git answers while a bump goes to main: `remote` is what main reads back as. */
const bumping = (remote = SHA) => (line: string): CommandResult | void => {
  if (line === "git rev-parse HEAD") return result(0, `${SHA}\n`);
  if (line.startsWith("git ls-remote")) return result(0, `${remote}\trefs/heads/main\n`);
  if (line.startsWith("git diff --name-only")) return result(0, "mobile/mobile-version.txt\n");
};

const PUSH = "git push --quiet origin HEAD:refs/heads/main";

describe("the version bump", () => {
  it("is written by the app's script, committed, pushed to main and read back", async () => {
    const { deps, git, ran, said, lines } = fake(bumping());
    expect(await bumpMain(deps, git, tree, "1.2.3")).toBe(SHA);
    const script = join(apps, "scripts", "mobile-release.sh");
    expect(lines()).toEqual([`${script} 1.2.3 --here`, "git diff --name-only HEAD~1 HEAD", "git rev-parse HEAD", PUSH, "git ls-remote origin refs/heads/main"]);
    expect(ran[0]?.options).toEqual({ cwd: apps, timeoutMs: 120_000 });
    expect(ran[3]?.options).toEqual({ cwd: tree, timeoutMs: 600_000, env: { PREPUSH_SKIP: "ios" }, stderr: "merged" });
    expect(said).toEqual([`main bumped to 1.2.3 at ${SHA.slice(0, 9)} (pre-push iOS compile check skipped: the archive compiles it)`]);
  });

  it("is looked for in main's history when main has already moved on", async () => {
    const { deps, git, lines } = fake(bumping(OTHER));
    expect(await bumpMain(deps, git, tree, "1.2.3")).toBe(SHA);
    expect(lines().slice(-2)).toEqual(["git fetch --quiet origin main", `git merge-base --is-ancestor ${SHA} origin/main`]);
  });

  it("stops when the app's script fails, before anything is pushed", async () => {
    const { deps, git, ran } = fake((line) => (line.includes("mobile-release.sh") ? result(1, "", "no version file") : undefined));
    await expect(bumpMain(deps, git, tree, "1.2.3")).rejects.toThrow("mobile-release.sh exited 1: no version file");
    expect(ran).toHaveLength(1);
  });

  it("is refused when the commit touches anything outside the apps' folder, naming each path", async () => {
    const { deps, git, lines } = fake((line) => (line.startsWith("git diff") ? result(0, "mobile/a\nserver/b\nc\n") : undefined));
    await expect(bumpMain(deps, git, tree, "1.2.3")).rejects.toThrow("the version bump touched server/b, c, outside mobile/; nothing was pushed");
    expect(lines()).not.toContain(PUSH);
  });

  it("is rebased and pushed again when another push got there first", async () => {
    let pushes = 0;
    const ahead = bumping();
    const { deps, git, said, lines } = fake((line) => (line === PUSH && ++pushes < 3 ? result(1, "rejected") : ahead(line)));
    expect(await bumpMain(deps, git, tree, "1.2.3")).toBe(SHA);
    expect(lines().filter((line) => /^git (push|fetch|rebase)/.test(line))).toEqual([
      PUSH, "git fetch --quiet origin main", "git rebase --quiet origin/main",
      PUSH, "git fetch --quiet origin main", "git rebase --quiet origin/main",
      PUSH,
    ]);
    expect(said.slice(0, 2)).toEqual(["push raced another commit; rebasing (attempt 1)", "push raced another commit; rebasing (attempt 2)"]);
  });

  it("gives up after the third refused push, saying what git said", async () => {
    const { deps, git, lines } = fake((line) => (line === PUSH ? result(1, "rejected") : undefined));
    await expect(bumpMain(deps, git, tree, "1.2.3")).rejects.toThrow("git exited 1: rejected");
    expect(lines().filter((line) => line === PUSH)).toHaveLength(3);
  });
});

/** The iOS script: streams `printed`, leaves altool's upload log and exits with `code`. */
const iosScript = (printed: readonly string[] = [], code = 0, uploadLog = fixture("altool-upload.txt")) => (_line: string, options: CommandOptions) => {
  for (const line of printed) options.onLine?.(line);
  mkdirSync(join(apps, "ios", "build", "release"), { recursive: true });
  writeFileSync(join(apps, "ios", "build", "release", "upload.log"), uploadLog);
  return result(code);
};

describe("the iOS build", () => {
  it("runs the app's script and answers with the upload's build id", async () => {
    const { deps, ran } = fake(iosScript());
    expect(await buildIos(deps, tree, logs)).toBe("e352007c-db06-4c71-9d33-a9a5aab21183");
    expect(ran.map((r) => r.argv)).toEqual([[join(apps, "scripts", "ios-release.sh")]]);
    expect(ran[0]?.options).toMatchObject({ cwd: apps, timeoutMs: 5_400_000, stderr: "merged" });
    expect(ran[0]?.options).not.toHaveProperty("env");
  });

  it("echoes the script's milestones and Gradle's outcome and publishing, and logs every line", async () => {
    const milestones = ["▸ archiving", "\u001b[32m✓\u001b[0m uploaded", "\u001b[31m✗\u001b[0m failed", "! careful", "BUILD SUCCESSFUL in 3s", "build failed", "> Task :app:publishReleaseBundle"];
    const noise = ["plain", "a ▸ b", "  > Task :app:publishReleaseBundle", "> Task :app:compile"];
    const { deps, said } = fake(iosScript([...milestones, ...noise]));
    await buildIos(deps, tree, logs);
    expect(said).toEqual(milestones.map((line) => `[ios] ${line}`));
    expect(readFileSync(join(logs, "ios.log"), "utf8")).toBe([...milestones, ...noise].map((line) => `${line}\n`).join(""));
  });

  it("fails naming the script and the full log", async () => {
    const { deps } = fake(iosScript([], 65));
    await expect(buildIos(deps, tree, logs)).rejects.toThrow(`[ios] ${join(apps, "scripts", "ios-release.sh")} exited 65 -- full log: ${join(logs, "ios.log")}`);
  });

  it("fails when the upload left no build id", async () => {
    const { deps } = fake(iosScript([], 0, "nothing uploaded"));
    await expect(buildIos(deps, tree, logs)).rejects.toThrow(`[ios] no Delivery UUID in ${join(apps, "ios", "build", "release", "upload.log")}`);
  });

  it.each([
    [[new Error("disk full"), new Error("closed")], "disk full"],
    [["not an error"], "log write failed"],
  ])("says the first failure to write the log, and builds all the same (%#)", async (failures, said) => {
    const pending = [...failures];
    const full: WorkFiles = { ...nodeFiles, openLog: async () => ({ append: () => Promise.reject(pending.shift()), close: async () => {} }) };
    const built = fake(iosScript(failures.map(() => "line")), full);
    await buildIos(built.deps, tree, logs);
    expect(built.said).toEqual([`[ios] could not write ${join(logs, "ios.log")}: ${said}`]);
  });
});

describe("the Android build", () => {
  const build = (deps: ReleaseDeps) => buildAndroid(deps, tree, logs, "1.2.3", SHA, 77);
  const tagScript = () => join(apps, "scripts", "tag-mobile-release.sh");

  it("tests and publishes with Gradle, signed, then tags the commit", async () => {
    const { deps, ran, said } = fake((line, options) => {
      if (line.startsWith("./gradlew")) options.onLine?.("BUILD SUCCESSFUL");
    });
    expect(await build(deps)).toBe(77);
    expect(ran.map((r) => r.argv)).toEqual([
      ["./gradlew", "--no-daemon", ":app:testDebugUnitTest", ":app:publishReleaseBundle"],
      [tagScript(), "android", "1.2.3", SHA],
    ]);
    expect(ran[0]?.options).toMatchObject({ cwd: join(apps, "android"), env: { APP_VERSION_CODE: "77", APP_RELEASE_STORE_FILE: join(logs, "signing", "app-release.jks") } });
    expect(ran[1]?.options).toEqual({ cwd: apps, timeoutMs: 120_000 });
    expect(said).toEqual(["[android] BUILD SUCCESSFUL"]);
  });

  it("builds with the main checkout's local.properties when it has one", async () => {
    const own = join(dir, "repo", "mobile/", "android");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "local.properties"), "sdk.dir=/sdk\n");
    await build(fake().deps);
    expect(readFileSync(join(apps, "android", "local.properties"), "utf8")).toBe("sdk.dir=/sdk\n");
  });

  it("builds without one when there is none", async () => {
    await build(fake().deps);
    expect(existsSync(join(apps, "android", "local.properties"))).toBe(false);
  });

  it("only says a tag that could not be made: the build is already published", async () => {
    const { deps, said } = fake((line) => (line.startsWith(tagScript()) ? result(1, "", "tag exists") : undefined));
    expect(await build(deps)).toBe(77);
    expect(said).toEqual([`[android] tag-mobile-release.sh exited 1: tag exists`]);
  });
});

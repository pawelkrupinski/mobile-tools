/** The steps of a release that make something: the version bump on main and the two builds. */
import { join } from "node:path";
import type { AscBuildId } from "../ids.js";
import { RELEASE_REMOTE } from "../config.js";
import { describeFailure, messageOf } from "../host/failures.js";
import { Git, MINUTE, type ReleaseDeps } from "./deps.js";
import { deliveryUuid } from "./ios.js";
import { withAndroidSigning } from "./signing.js";

/** Whether `sha` is on the release remote's main, however far main has moved since it was pushed. */
async function onMain(git: Git, worktree: string, sha: string): Promise<boolean> {
  await git.run(["fetch", "--quiet", RELEASE_REMOTE, "main"], worktree);
  return git.succeeds(["merge-base", "--is-ancestor", sha, `${RELEASE_REMOTE}/main`], worktree);
}

/** In a repository the apps share, the bump commit may touch their folder alone: anything else would ride to main unreviewed. */
async function refuseBumpOutsideApps(appRoot: string, git: Git, worktree: string): Promise<void> {
  if (!appRoot) return;
  const outside = (await git.run(["diff", "--name-only", "HEAD~1", "HEAD"], worktree)).split("\n").filter((path) => path && !path.startsWith(appRoot));
  if (outside.length) throw new Error(`the version bump touched ${outside.join(", ")}, outside ${appRoot}; nothing was pushed`);
}

/**
 * Commit the bump on top of main and push it straight to main. Retries a race with another push by
 * rebasing: the bump touches only mobile-version.txt and the pbxproj, so it replays cleanly.
 * The pre-push hook's iOS compile check is skipped -- the archive that follows compiles the app
 * target for real, from this exact commit.
 */
export async function bumpMain(deps: ReleaseDeps, git: Git, worktree: string, version: string): Promise<string> {
  const apps = join(worktree, deps.project.appRoot);
  const bump = await deps.run([join(apps, "scripts", "mobile-release.sh"), version, "--here"], { cwd: apps, timeoutMs: 2 * MINUTE });
  if (bump.code !== 0) throw new Error(describeFailure(["mobile-release.sh"], bump));
  await refuseBumpOutsideApps(deps.project.appRoot, git, worktree);
  for (let attempt = 1; ; attempt++) {
    const sha = await git.run(["rev-parse", "HEAD"], worktree);
    const argv = ["git", "push", "--quiet", RELEASE_REMOTE, "HEAD:refs/heads/main"];
    const push = await deps.run(argv, {
      cwd: worktree,
      timeoutMs: 10 * MINUTE,
      env: { PREPUSH_SKIP: "ios" },
      stderr: "merged",
    });
    if (push.code === 0) {
      const remote = (await git.run(["ls-remote", RELEASE_REMOTE, "refs/heads/main"])).split("\t")[0];
      // Another agent landing in the window after our push moves main on: the bump is still on it.
      if (remote !== sha && !(await onMain(git, worktree, sha))) throw new Error(`pushed ${sha} but ${RELEASE_REMOTE}/main is ${remote}`);
      deps.log(`main bumped to ${version} at ${sha.slice(0, 9)} (pre-push iOS compile check skipped: the archive compiles it)`);
      return sha;
    }
    if (attempt >= 3) throw new Error(describeFailure(argv, push));
    deps.log(`push raced another commit; rebasing (attempt ${attempt})`);
    await git.run(["fetch", "--quiet", RELEASE_REMOTE, "main"], worktree);
    await git.run(["rebase", "--quiet", `${RELEASE_REMOTE}/main`], worktree);
  }
}

async function logged(deps: ReleaseDeps, argv: readonly string[], cwd: string, logFile: string, prefix: string, env?: Record<string, string>): Promise<void> {
  // ONE handle and ONE write at a time. A concurrent appendFile per line reordered the log (each
  // opens the file on its own pool thread), held thousands of descriptors open over a Gradle build,
  // and a write that failed mid-build was an unhandled rejection that killed the release outright.
  const file = await deps.files.openLog(logFile);
  let written: Promise<unknown> = Promise.resolve();
  let writeFailure: Error | null = null;
  const run = deps.run(argv, {
    cwd,
    timeoutMs: 90 * MINUTE,
    stderr: "merged",
    ...(env ? { env } : {}),
    onLine: (line) => {
      written = written.then(() => file.append(line)).catch((error: unknown) => (writeFailure ??= error instanceof Error ? error : new Error("log write failed")));
      // The iOS script prints its own ▸/✓ milestones; Gradle's task lines are too many to echo.
      if (/^\S*[▸✓✗!]/.test(line) || /BUILD (SUCCESSFUL|FAILED)|^> Task .*publish/i.test(line)) deps.log(`${prefix} ${line}`);
    },
  });
  let result: Awaited<typeof run>;
  try {
    result = await run;
  } finally {
    await written;
    await file.close();
  }
  if (writeFailure) deps.log(`${prefix} could not write ${logFile}: ${messageOf(writeFailure)}`);
  if (result.code !== 0) throw new Error(`${prefix} ${describeFailure(argv, result)} -- full log: ${logFile}`);
}

/** ios-release.sh: test, archive, upload, tag. Returns the build id from altool's Delivery UUID. */
export async function buildIos(deps: ReleaseDeps, worktree: string, logs: string): Promise<AscBuildId> {
  const apps = join(worktree, deps.project.appRoot);
  await logged(deps, [join(apps, "scripts", "ios-release.sh")], apps, join(logs, "ios.log"), "[ios]");
  const uploadLog = join(apps, "ios", "build", "release", "upload.log");
  const id = deliveryUuid(await deps.files.readText(uploadLog));
  if (!id) throw new Error(`[ios] no Delivery UUID in ${uploadLog}`);
  return id;
}

/** Unit tests, signed AAB, upload to `internal`, then tag the commit it was built from. */
export async function buildAndroid(deps: ReleaseDeps, worktree: string, logs: string, version: string, sha: string, versionCode: number): Promise<number> {
  const apps = join(worktree, deps.project.appRoot);
  const androidDir = join(apps, "android");
  const localProperties = join(deps.repoDir, deps.project.appRoot, "android", "local.properties");
  if (deps.files.exists(localProperties)) await deps.files.copy(localProperties, join(androidDir, "local.properties"));
  await withAndroidSigning({ project: deps.project, secrets: deps.secrets, files: deps.files }, join(logs, "signing"), (signing) =>
    logged(deps, ["./gradlew", "--no-daemon", ":app:testDebugUnitTest", ":app:publishReleaseBundle"], androidDir, join(logs, "android.log"), "[android]", { ...signing, [`${deps.project.gradleEnvPrefix}_VERSION_CODE`]: String(versionCode) }),
  );
  const tag = await deps.run([join(apps, "scripts", "tag-mobile-release.sh"), "android", version, sha], { cwd: apps, timeoutMs: 2 * MINUTE });
  if (tag.code !== 0) deps.log(`[android] ${describeFailure(["tag-mobile-release.sh"], tag)}`);
  return versionCode;
}

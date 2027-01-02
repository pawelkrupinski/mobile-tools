/**
 * One command from main to both stores: inspect → plan → (bump main) → build both in parallel from
 * ONE commit → submit iOS → promote Android.
 *
 * ORDER OF THE PUBLIC STEPS. Nothing reaches a user until both builds have uploaded: a failed
 * build leaves an unsubmitted App Store build and an internal-track Play build, both invisible.
 * Then iOS is submitted BEFORE Android is promoted, because a submission can be cancelled and a
 * production release cannot be taken back -- if Apple's readiness check refuses the version, Play
 * has not moved and a rerun finishes the job (plan.ts's FINISH) under the same version.
 *
 * ONE COMMIT. Both builds run in one detached worktree at the release commit, locally: the Android
 * CI dispatch builds whatever main's head is when it starts (not necessarily this commit), and its
 * run_number version codes are now far below Play's epoch-second ones.
 */
import { join } from "node:path";
import { errorCode, messageOf } from "../host/failures.js";
import { appPaths, RELEASE_REMOTE, versionFile } from "../config.js";
import { iosAppId, retryingReads } from "../app-stores/clients.js";
import { inspectAndroid, internalBuildFor, nextVersionCode, promoteAndroid, type AndroidState } from "./android.js";
import { buildAndroid, buildIos, bumpMain } from "./builds.js";
import { Git, type ReleaseDeps } from "./deps.js";
import { describeIosPlan, existingBuild, inspectIos, planIosVersion, submitIos, type IosState } from "./ios.js";
import type { Notes } from "./notes.js";
import { planRelease, storeVersion, tagName, type Plan, type Platform } from "./plan.js";

export type { ReleaseDeps };

export interface ReleaseOptions {
  readonly dryRun: boolean;
  readonly requested?: string;
  readonly force: boolean;
  readonly notes: Notes;
  readonly overwriteNotes: boolean;
  /** Release to this store only, leaving the other exactly as it is (a one-store fix while the other is in review). */
  readonly only?: Platform;
}

const STORE_NAME: Record<Platform, string> = { ios: "the App Store", android: "Google Play" };

export interface Inspection {
  readonly mainSha: string;
  readonly onMain: string;
  readonly ios: IosState;
  readonly android: AndroidState;
  readonly tags: ReadonlyMap<string, string>;
  readonly plan: Plan;
}

export async function inspect(deps: ReleaseDeps, options: Pick<ReleaseOptions, "requested" | "force" | "only">): Promise<Inspection> {
  const git = new Git(deps);
  await git.run(["fetch", "--quiet", RELEASE_REMOTE, "main"]);
  const mainSha = await git.run(["rev-parse", `${RELEASE_REMOTE}/main`]);
  const onMain = await git.run(["show", `${mainSha}:${versionFile(deps.project)}`]);
  const [ios, android, tags] = await Promise.all([
    iosAppId(deps.asc, deps.project.ios).then((appId) => inspectIos(deps.asc, appId)),
    inspectAndroid(deps.play),
    git.remoteTags(),
  ]);
  // A tag's commit may not be local yet, and the diff below needs it. --force: the lanes force-move
  // these tags on a re-upload, so a stale local copy must not win.
  await git.run(["fetch", "--quiet", "--force", RELEASE_REMOTE, "refs/tags/mobile-*:refs/tags/mobile-*"]);
  const tagShas = [...new Set(tags.values())];
  const unchanged = new Map<string, boolean>();
  for (const sha of tagShas) unchanged.set(sha, await git.succeeds(["diff", "--quiet", sha, mainSha, "--", ...appPaths(deps.project)]));
  const plan = planRelease({ onMain, ios, android, tags, appUnchangedSince: (sha) => unchanged.get(sha) ?? false, ...options });
  return { mainSha, onMain, ios, android, tags, plan };
}

export function describeInspection(inspection: Inspection, only: Platform | undefined, appRoot: string): string[] {
  const { ios, android, plan } = inspection;
  const lines = [
    `main        ${inspection.mainSha.slice(0, 9)}  ${appRoot}mobile-version.txt ${inspection.onMain}`,
    `App Store   ${storeVersion(inspection, "ios") ?? "none"}${ios.pending ? `  (pending: ${ios.pending.versionString} ${ios.pending.state})` : ""}`,
    `Play        ${storeVersion(inspection, "android") ?? "none"}${android.unreleased.length ? `  (testing tracks: ${android.unreleased.join(", ")})` : ""}`,
  ];
  if (plan.kind === "nothing") return [...lines, `→ nothing to release: ${plan.reason}`];
  const { decision } = plan;
  lines.push(`→ ${decision.version}: ${decision.reason}${decision.bump ? ` (main will be bumped to ${decision.version})` : ""}`);
  let iosPlan: string;
  try {
    iosPlan = describeIosPlan(planIosVersion(ios, decision.version), decision.version);
  } catch (error) {
    iosPlan = `BLOCKED: ${messageOf(error)}`;
  }
  const skipped = (platform: Platform) => only !== undefined && only !== platform;
  lines.push(skipped("ios") ? `  iOS      left as it is (--only ${only})` : `  iOS      archive + upload → ${iosPlan} → submit for review`);
  lines.push(skipped("android") ? `  Android  left as it is (--only ${only})` : `  Android  build + upload to internal → promote to production`);
  return lines;
}

export async function release(given: ReleaseDeps, options: ReleaseOptions): Promise<void> {
  const deps = { ...given, asc: retryingReads(given.asc, given.sleep) };
  const { log } = deps;
  const inspection = await inspect(deps, options);
  describeInspection(inspection, options.only, deps.project.appRoot).forEach((line) => log(line));
  const { plan } = inspection;
  if (plan.kind === "nothing" || options.dryRun) return;
  const { version } = plan.decision;
  if (options.only !== "android") planIosVersion(inspection.ios, version); // throws on an approved-but-unreleased record, before any build

  const lock = await lockVersion(deps, version);
  try {
    await releaseVersion(deps, options, inspection, version);
  } finally {
    // Said, never thrown: a lock left behind is taken over, and a release that went out must not read as failed.
    await deps.files.remove(lock).catch((error: unknown) => log(`could not remove the release lock ${lock}: ${messageOf(error)}`));
  }
}

/** The release worktree of `version`; its lock and logs sit beside it. */
const releasePath = (deps: Pick<ReleaseDeps, "project" | "workDir">, version: string): string => join(deps.workDir, `${deps.project.slug}-mobile-release-${version}`);

/** What taking the release lock works through. */
export type LockDeps = Pick<ReleaseDeps, "project" | "workDir" | "files" | "processes">;

/**
 * ONE RELEASE OF A VERSION AT A TIME. Each run of a version works in the same worktree, and starts by
 * removing whatever is there -- without this, a second run deleted the first one's worktree in the
 * middle of its Gradle or Xcode build. A lock left by a run that died (its process gone) is taken over.
 */
export async function lockVersion(deps: LockDeps, version: string): Promise<string> {
  const { files, processes } = deps;
  const lock = `${releasePath(deps, version)}.lock`;
  await files.ensureDir(deps.workDir);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await files.createExclusive(lock, String(processes.pid))) return lock;
    const found = await files.readText(lock).catch(goneAsNull);
    if (found === null) continue;
    const holder = Number(found.trim());
    if (lockState(holder, (pid) => processes.alive(pid)) === "held") throw new Error(`a release of ${version} is already running (pid ${holder}); its lock is ${lock}`);
    await removeStaleLock(deps, lock, found);
  }
  throw new Error(`could not take the release lock ${lock}`);
}

/**
 * Removes `lock` only while it still reads `found`: another run may have taken it over since, and its lock is live.
 * Only the holder of `<lock>.takeover` removes a stale lock, so it cannot change between that read and the removal.
 * A takeover file left by a run that died in that moment is never taken over itself: it is removed by hand.
 */
async function removeStaleLock({ files, processes }: LockDeps, lock: string, found: string): Promise<void> {
  const takeover = `${lock}.takeover`;
  if (!(await files.createExclusive(takeover, String(processes.pid)))) {
    throw new Error(`another run is taking over the release lock ${lock}; if no release is running, remove ${takeover}`);
  }
  try {
    if ((await files.readText(lock).catch(goneAsNull)) === found) await files.remove(lock);
  } finally {
    await files.remove(takeover);
  }
}

/** A lock gone between finding it and reading it is free to take. One that cannot be read may name a live holder, so that throws. */
function goneAsNull(error: unknown): null {
  if (errorCode(error) === "ENOENT") return null;
  throw error;
}

/** Whether the lock's holder (the pid it names, 0 or NaN when it names none) is a live run; otherwise the lock is stale. */
export function lockState(holder: number, alive: (pid: number) => boolean): "held" | "stale" {
  return holder > 0 && alive(holder) ? "held" : "stale";
}

/** Which of the two builds this run does, and which an already-uploaded build from this very commit lets it skip. */
export interface BuildChoice {
  readonly included: boolean;
  readonly resumable: boolean;
}

/** Whether this run moved main to the version: a bump made a new commit, which no earlier upload was built from. */
export type MainBump = "bumped" | "unchanged";

/**
 * A build already uploaded for this version from this very commit is reused, not rebuilt: that is how a run that
 * stopped before anything went public picks up where it left off. Not after a bump, which made a new commit.
 */
export function buildChoices(
  inspection: Pick<Inspection, "tags">,
  version: string,
  releaseSha: string,
  main: MainBump,
  only?: Platform,
): Record<Platform, BuildChoice> {
  const choice = (platform: Platform): BuildChoice => ({
    included: only === undefined || only === platform,
    resumable: main === "unchanged" && inspection.tags.get(tagName(platform, version)) === releaseSha,
  });
  return { ios: choice("ios"), android: choice("android") };
}

/** The message of a release whose build failed: what failed, and where to look. */
export function buildFailureMessage(failures: readonly string[], worktree: string, logs: string): string {
  return `build failed, nothing submitted or promoted (worktree kept at ${worktree}, logs in ${logs}):\n  ${failures.join("\n  ")}`;
}

async function releaseVersion(deps: ReleaseDeps, options: ReleaseOptions, inspection: Inspection, version: string): Promise<void> {
  const { log } = deps;
  const { plan } = inspection;
  if (plan.kind === "nothing") return;
  const git = new Git(deps);
  const worktree = releasePath(deps, version);
  const logs = `${releasePath(deps, version)}-logs`;
  await deps.files.ensureDir(logs);
  if (deps.files.exists(worktree)) await git.run(["worktree", "remove", "--force", worktree]);
  await git.run(["worktree", "add", "--quiet", "--detach", worktree, inspection.mainSha]);

  let releaseSha = inspection.mainSha;
  if (plan.decision.bump) releaseSha = await bumpMain(deps, git, worktree, version);

  const choices = buildChoices(inspection, version, releaseSha, plan.decision.bump ? "bumped" : "unchanged", options.only);
  const [ios, android] = await Promise.allSettled([
    (async () => {
      if (!choices.ios.included) return null;
      const resumed = choices.ios.resumable ? await existingBuild(deps.asc, await iosAppId(deps.asc, deps.project.ios), version) : null;
      const buildId = resumed ?? (await buildIos(deps, worktree, logs));
      log(`[ios] ${resumed ? "resuming with already-uploaded" : "uploaded"} build ${buildId}`);
      return buildId;
    })(),
    (async () => {
      if (!choices.android.included) return null;
      const resumed = choices.android.resumable ? internalBuildFor(inspection.android, version) : null;
      const versionCode = resumed ?? (await buildAndroid(deps, worktree, logs, version, releaseSha, nextVersionCode(inspection.android, deps.nowSeconds())));
      log(`[android] ${resumed ? "resuming with internal-track" : "uploaded"} version code ${versionCode}`);
      return versionCode;
    })(),
  ]);
  if (ios.status === "rejected" || android.status === "rejected") {
    const failures = [ios, android].flatMap((outcome) => (outcome.status === "rejected" ? [messageOf(outcome.reason)] : []));
    throw new Error(buildFailureMessage(failures, worktree, logs));
  }

  const pace = { sleep: deps.sleep, log: (line: string) => log(`[ios] ${line}`) };
  if (ios.value !== null) await submitIos(deps.asc, {
    appId: await iosAppId(deps.asc, deps.project.ios),
    privacyPolicyUrls: deps.project.ios.privacyPolicyUrls,
    version,
    buildId: ios.value,
    notes: options.notes,
    overwriteNotes: options.overwriteNotes,
  }, pace);
  if (android.value !== null) await promoteAndroid(deps.play, { version, versionCode: android.value, notes: options.notes }, (line) => log(`[android] ${line}`));
  await git.run(["worktree", "remove", "--force", worktree]);
  log(`released ${version} to ${options.only ? STORE_NAME[options.only] : "both stores"} from ${releaseSha.slice(0, 9)}`);
}


/**
 * One build of the mobile page: ask both stores, then diff each platform's OWN directory from ITS
 * OWN baseline -- the independence is the whole point (see stores.ts).
 */
import { platformPaths } from "../config.js";
import type { Executor } from "../host/exec.js";
import { fetchMobileTags, mobileTagSha, releaseCommitFor, unreleasedCommits } from "./git.js";
import { allPlatformsNetworkFailed, type MobileState, type Platform, type Submitted } from "./model.js";
import type { StoreState } from "./stores.js";
import type { RepositoryCheck } from "./repository.js";

export interface MobileSources {
  readonly run: Executor;
  readonly repoDir: string;
  readonly ios: () => Promise<StoreState>;
  readonly android: () => Promise<StoreState>;
  readonly now: () => number;
  readonly languages: readonly string[];
  readonly appRoot: string;
  readonly sharedPaths: readonly string[];
  /** Absent: the checkout is taken as complete. */
  readonly repository?: () => Promise<RepositoryCheck>;
}

const PLATFORMS = [
  { name: "iOS", subdir: "ios", source: "ios" },
  { name: "Android", subdir: "android", source: "android" },
] as const;
type PlatformName = (typeof PLATFORMS)[number]["subdir"];

/**
 * Which commit the pending version was built from -- found the same way as the live one's, so it
 * is the exact submitted build whenever the release tagged it -- and which unreleased commits that
 * build carries.
 */
async function submittedOf({ run, repoDir }: MobileSources, subdir: PlatformName, paths: readonly string[], baseline: string | null, version: string | null): Promise<Submitted | null> {
  const commit = await releaseCommitFor(run, repoDir, version, subdir);
  if (!commit) return null;
  const carried = baseline ? await unreleasedCommits(run, repoDir, baseline, paths, commit) : [];
  return { commit, includes: (carried ?? []).map((carriedCommit) => carriedCommit.sha) };
}

function failedPlatform(name: string, state: Extract<StoreState, { readonly error: string }>): Platform {
  return {
    name,
    fetchFailed: true,
    error: state.error,
    networkError: state.networkError,
    ...(state.vaultLocked ? { vaultLocked: true as const } : {}),
    ...(state.unavailable ? { unavailable: true as const } : {}),
  };
}

/** What a store answered, with no checkout to compare it with. */
function uncompared(name: string, state: Extract<StoreState, { readonly error: null }>): Platform {
  const { liveVersion, liveExtra, pending } = state;
  return { name, fetchFailed: false, liveVersion, liveExtra, pending, submitted: null, baseline: null, commits: null, error: null };
}

async function platformOf(sources: MobileSources, readable: boolean, name: string, subdir: PlatformName, state: StoreState): Promise<Platform> {
  if (state.error !== null) return failedPlatform(name, state);
  if (!readable) return uncompared(name, state);
  const { run, repoDir } = sources;
  const paths = platformPaths(sources, subdir);
  const version = state.liveVersion;
  // Looked up ONCE: it is both a candidate baseline and, when rejected, what the error names.
  const tagSha = await mobileTagSha(run, repoDir, subdir, version);
  const baseline = await releaseCommitFor(run, repoDir, version, subdir, tagSha);
  const commits = baseline ? await unreleasedCommits(run, repoDir, baseline, paths) : null;
  const submitted = state.pending ? await submittedOf(sources, subdir, paths, baseline, state.pending.version) : null;
  let error: string | null = null;
  if (version === null) error = "never released to this store yet";
  else if (!baseline && tagSha) {
    error = `mobile-${subdir}-${version} tags ${tagSha.slice(0, 10)}, which isn't reachable from HEAD — probably built from a branch never merged back`;
  } else if (!baseline) error = `no commit found matching 'Release mobile ${version}'`;
  return {
    name,
    fetchFailed: false,
    liveVersion: version,
    liveExtra: state.liveExtra,
    pending: state.pending,
    submitted,
    baseline,
    commits,
    error,
  };
}

/** Why no release can start: what the checkout lacks, then what the stores lack. */
function blockersOf(repository: RepositoryCheck, platforms: readonly Platform[]): string[] {
  const stores = platforms.flatMap((platform) => (platform.fetchFailed && platform.unavailable ? [`${platform.name}: ${platform.error}`] : []));
  return [...repository.problems, ...stores];
}

export async function buildMobile(sources: MobileSources): Promise<MobileState> {
  const started = sources.now();
  const repository = (await sources.repository?.()) ?? { readable: true, problems: [] };
  // The tag fetch overlaps the two store round trips; it must land before any tag is resolved.
  const tags = repository.readable ? fetchMobileTags(sources.run, sources.repoDir) : Promise.resolve(false);
  const asked = await Promise.all(PLATFORMS.map(({ name, subdir, source }) => sources[source]().then((state) => ({ name, subdir, state }))));
  await tags;
  const platforms = await Promise.all(asked.map(({ name, subdir, state }) => platformOf(sources, repository.readable, name, subdir, state)));
  const blockers = blockersOf(repository, platforms);
  return { ready: true, builtAt: started, took: (sources.now() - started) / 1000, platforms, languages: sources.languages, appRoot: sources.appRoot, buildError: null, ...(blockers.length ? { blockers } : {}) };
}

/**
 * LONGER THAN THE FLEET PAGE'S CADENCE, because a build signs two fresh JWTs and round-trips to
 * Apple and Google, and the answer changes maybe once a day.
 */
export const REBUILD_MS = 600_000;
/**
 * How soon a build that failed for a NETWORK reason on every platform (or threw) is retried,
 * instead of sitting on the full cadence: a DNS blip that clears in under a minute should not need
 * somebody to notice a red box and press Refresh.
 */
export const RETRY_FLOOR_MS = 60_000;

/** When to build next, given the build just produced (null: it threw). */
export function nextBuildDelayMs(state: MobileState | null): number {
  return state === null || allPlatformsNetworkFailed(state) ? RETRY_FLOOR_MS : REBUILD_MS;
}

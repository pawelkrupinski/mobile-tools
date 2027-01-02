/**
 * The Play half of a release: read the tracks, and promote the build gradle-play-publisher put on
 * `internal` to `production`.
 *
 * Promotion is a direct track PUT in one edit rather than `:app:promoteReleaseArtifact`: it needs no
 * keystore or Gradle, and GPP's `-Ptrack=production` variant has already once promoted internal
 * onto ITSELF and reported BUILD SUCCESSFUL. Either way the proof is the same -- read production
 * back in a fresh edit, never trust the exit status.
 */
import { HttpError, mayHaveApplied, messageOf } from "../host/failures.js";
import type { PlayApi, PlayTrack } from "../app-stores/clients.js";
import type { PlayEditId } from "../ids.js";
import { listingLanguages, playEditId, playTrack, playTracks } from "../app-stores/wire.js";
import { PLAY_NOTES_LIMIT, type Notes } from "./notes.js";
import { isVersion } from "./version.js";

export interface AndroidState {
  readonly tracks: readonly PlayTrack[];
  /** Release names on production: what reached users. */
  readonly released: readonly string[];
  /** Version names only on testing tracks. */
  readonly unreleased: readonly string[];
  /** Every version code any track has ever held -- Play refuses one it has seen. */
  readonly versionCodes: readonly number[];
}

/** Play leaves the list out of a track with no release, and out of a release with no build. */
const releasesOf = (track: PlayTrack | undefined) => track?.releases ?? [];
const codesOf = (release: ReturnType<typeof releasesOf>[number]) => release.versionCodes ?? [];

export function androidStateFrom(tracks: readonly PlayTrack[]): AndroidState {
  const names = (of: readonly PlayTrack[]) => of.flatMap((track) => releasesOf(track).map((release) => release.name ?? "")).filter(Boolean);
  const released = names(tracks.filter((track) => track.track === "production"));
  return {
    tracks,
    released,
    // Only version-shaped names: the alpha track still holds a release called "Initial".
    unreleased: names(tracks).filter((name) => isVersion(name) && !released.includes(name)),
    versionCodes: tracks.flatMap((track) => releasesOf(track).flatMap((release) => codesOf(release).map(Number))),
  };
}

/** Drops an uncommitted edit. Google expires one left behind, so a failure here is said and nothing else. */
async function discardEdit(play: PlayApi, editId: PlayEditId, token: string): Promise<void> {
  await play.send("DELETE", `/edits/${editId}`, token).catch((error: unknown) => console.warn(`could not drop the Play edit ${editId}: ${messageOf(error)}`));
}

/** Open an edit, run `work` in it, and throw the edit away -- a read changes nothing live. */
async function inEdit<T>(play: PlayApi, work: (editId: PlayEditId, token: string) => Promise<T>): Promise<T> {
  const token = await play.token();
  const editId = playEditId(await play.send("POST", "/edits", token));
  try {
    return await work(editId, token);
  } finally {
    await discardEdit(play, editId, token);
  }
}

export async function inspectAndroid(play: PlayApi): Promise<AndroidState> {
  return inEdit(play, async (editId, token) => androidStateFrom(playTracks(await play.get(`/edits/${editId}/tracks`, token))));
}

/**
 * A code above every one Play has seen and never below the clock's seconds. Epoch seconds is what
 * the local lane has used since 2.0.9 (1790075578), so CI's run_number (~300) can no longer ship;
 * taking the max keeps it monotonic even if a code ever came from somewhere else.
 */
export function nextVersionCode(state: AndroidState, nowSeconds: number): number {
  return Math.max(nowSeconds, ...state.versionCodes.map((code) => code + 1));
}

/** The internal-track release a resumed run can promote instead of rebuilding: same name, newest code. */
export function internalBuildFor(state: AndroidState, version: string): number | null {
  const internal = state.tracks.find((track) => track.track === "internal");
  const codes = releasesOf(internal).filter((release) => release.name === version).flatMap((release) => codesOf(release).map(Number));
  return codes.length ? Math.max(...codes) : null;
}

export interface AndroidPromotion {
  readonly version: string;
  readonly versionCode: number;
  readonly notes: Notes;
}

/** Play's word for a commit it will not send for review on its own (an earlier update stands rejected, 2026-11-11). */
const NOT_SENT_FOR_REVIEW = /changesNotSentForReview/;

/** What a commit left: Play answered it (sent for review, or held back), or the reply was lost and it may be live. */
type Commit =
  | { readonly reply: "received"; readonly review: "sent" | "held" }
  | { readonly reply: "lost"; readonly review: "held" | "unknown"; readonly cause: string };

/** One commit request. A refusal throws; a lost reply is returned, never retried: Play may have applied it. */
async function sendCommit(play: PlayApi, path: string, token: string, review: "sent" | "held"): Promise<Commit> {
  try {
    await play.send("POST", path, token);
    return { reply: "received", review };
  } catch (error) {
    if (!mayHaveApplied(error)) throw error;
    return { reply: "lost", review: review === "held" ? "held" : "unknown", cause: messageOf(error) };
  }
}

/**
 * Commit the edit. While an earlier update stands rejected Play refuses an automatic send (HTTP 400 naming
 * changesNotSentForReview): the edit is committed without it, and its review is sent by hand.
 */
async function commitEdit(play: PlayApi, editId: PlayEditId, token: string): Promise<Commit> {
  try {
    return await sendCommit(play, `/edits/${editId}:commit`, token, "sent");
  } catch (error) {
    if (!(error instanceof HttpError && error.status === 400 && NOT_SENT_FOR_REVIEW.test(error.message))) throw error;
    return sendCommit(play, `/edits/${editId}:commit?changesNotSentForReview=true`, token, "held");
  }
}

/** Production as a fresh edit reads it; a failed read says what that leaves unknown. */
async function readProduction(play: PlayApi, promotion: AndroidPromotion, commit: Commit): Promise<PlayTrack> {
  try {
    return await inEdit(play, async (readId, fresh) => playTrack(await play.get(`/edits/${readId}/tracks/production`, fresh)));
  } catch (error) {
    const known = commit.reply === "received" ? "Play accepted the commit" : `the reply to the commit was lost (${commit.cause})`;
    throw new Error(`${known}, but production could not be read: ${messageOf(error)}. ${lookFirst(promotion)}`);
  }
}

const lookFirst = (promotion: AndroidPromotion): string =>
  `Whether ${promotion.version} / ${promotion.versionCode} is released is unknown: look in the Play Console before releasing again.`;

/** Promote `versionCode` from internal to production, fully rolled out, then prove it landed. */
export async function promoteAndroid(play: PlayApi, promotion: AndroidPromotion, log: (line: string) => void): Promise<void> {
  const code = String(promotion.versionCode);
  const token = await play.token();
  const editId = playEditId(await play.send("POST", "/edits", token));
  let commit: Commit;
  try {
    const internal = playTrack(await play.get(`/edits/${editId}/tracks/internal`, token));
    if (!releasesOf(internal).some((release) => codesOf(release).includes(code))) {
      throw new Error(`version code ${code} is not on the internal track -- the upload did not land`);
    }
    const languages = listingLanguages(await play.get(`/edits/${editId}/listings`, token));
    const releaseNotes = languages.map((language) => ({ language, text: promotion.notes(language) }));
    const tooLong = releaseNotes.find((note) => note.text.length > PLAY_NOTES_LIMIT);
    if (tooLong) throw new Error(`Play release notes for ${tooLong.language} are ${tooLong.text.length} chars; the limit is ${PLAY_NOTES_LIMIT}`);
    await play.send("PUT", `/edits/${editId}/tracks/production`, token, {
      track: "production",
      releases: [{ name: promotion.version, versionCodes: [code], status: "completed", releaseNotes }],
    });
    commit = await commitEdit(play, editId, token);
  } catch (error) {
    // Uncommitted, the edit changed nothing live; drop it so it does not linger.
    await discardEdit(play, editId, token);
    throw error;
  }
  if (commit.reply === "received") log(`committed production ${promotion.version} / ${code}`);
  await proveReleased(play, promotion, commit, log);
}

/** Production must show the build: after an answered commit as proof, after a lost reply as the only answer there is. */
async function proveReleased(play: PlayApi, promotion: AndroidPromotion, commit: Commit, log: (line: string) => void): Promise<void> {
  const code = String(promotion.versionCode);
  const production = await readProduction(play, promotion, commit);
  const live = releasesOf(production).find((release) => release.status === "completed" && codesOf(release).includes(code));
  if (!live) {
    const shows = `production does not show ${promotion.version} / ${code} after the commit: ${JSON.stringify(releasesOf(production))}`;
    throw new Error(commit.reply === "received" ? shows : `the reply to the commit was lost (${commit.cause}) and ${shows}. ${lookFirst(promotion)}`);
  }
  if (commit.reply === "lost") log(`the reply to the commit was lost (${commit.cause}), but production shows it: carrying on`);
  reportReview(commit.review, promotion.version, log);
  log(`production reads ${live.name} / ${code} completed`);
}

/** What is left to do by hand about the review, if anything. */
function reportReview(review: Commit["review"], version: string, log: (line: string) => void): void {
  const byHand = "Play Console -> Publishing overview -> Send changes for review";
  if (review === "held") {
    log(`NOT SENT FOR REVIEW: Play holds back automatic review while an earlier update stands rejected. Send ${version} `
      + `for review by hand: ${byHand}.`);
  }
  if (review === "unknown") log(`whether ${version} was sent for review is unknown: check ${byHand}.`);
}

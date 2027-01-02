import { describe, expect, it, vi } from "vitest";
import type { PlayTrack } from "../../src/app-stores/clients.js";
import { androidStateFrom, internalBuildFor, nextVersionCode, promoteAndroid } from "../../src/mobile-release/android.js";
import { HttpError } from "../../src/host/failures.js";
import { FakePlay, fixtureJson } from "./fakes.js";
import { notesFrom } from "../kinowo.js";

const tracks = () => (fixtureJson("play-tracks.json") as { tracks: PlayTrack[] }).tracks;

describe("reading the tracks", () => {
  it("reads Play's real tracks: production released, nothing version-named held back", () => {
    const state = androidStateFrom(tracks());
    expect(state.released).toEqual(["2.0.9"]);
    expect(state.unreleased).toEqual([]); // alpha's "Initial" is not a version
    expect(Math.max(...state.versionCodes)).toBe(1790075578);
  });

  it("picks a version code above every one Play has seen, and never below the clock", () => {
    const state = androidStateFrom(tracks());
    expect(nextVersionCode(state, 1_790_500_000)).toBe(1_790_500_000);
    expect(nextVersionCode(state, 1_700_000_000)).toBe(1_790_075_579);
  });

  it("finds the internal build a resumed run can promote", () => {
    expect(internalBuildFor(androidStateFrom(tracks()), "2.0.9")).toBe(1790075578);
    expect(internalBuildFor(androidStateFrom(tracks()), "2.0.10")).toBeNull();
  });

  it("reports a version only testers have as unreleased, and one that reached production as released", () => {
    const state = androidStateFrom([
      { track: "production", releases: [{ name: "2.0.9", versionCodes: ["7"] }] },
      { track: "internal", releases: [{ name: "2.0.10", versionCodes: ["8"] }, { name: "2.0.9", versionCodes: ["7"] }] },
    ]);
    expect(state.released).toEqual(["2.0.9"]);
    expect(state.unreleased).toEqual(["2.0.10"]);
  });

  it("reads past a track with no releases and a release with no name or codes", () => {
    const state = androidStateFrom([{ track: "beta" }, { track: "production", releases: [{ status: "draft" }, { name: "2.0.9", versionCodes: ["7"] }] }]);
    expect(state.released).toEqual(["2.0.9"]);
    expect(nextVersionCode(state, 5)).toBe(8);
  });

  it("promotes only what the internal track holds: its newest code, never another track's", () => {
    const built = (...releases: PlayTrack["releases"] & object) => androidStateFrom([
      { track: "alpha", releases: [{ name: "2.0.10", versionCodes: ["99"] }] },
      { track: "internal", releases },
    ]);
    expect(internalBuildFor(built({ name: "2.0.10", versionCodes: ["11", "12"] }), "2.0.10")).toBe(12);
    expect(internalBuildFor(built({ name: "2.0.10" }), "2.0.10")).toBeNull();
    expect(internalBuildFor(androidStateFrom([{ track: "production" }]), "2.0.10")).toBeNull();
  });
});

describe("promoteAndroid", () => {
  const CODE = 1_790_500_000;
  const internal = { track: "internal", releases: [{ name: "2.0.10", status: "completed", versionCodes: [String(CODE)] }] };
  const routes = (productionAfter: unknown) => ({
    "POST /edits": (_: unknown, hit: number) => ({ id: `edit-${hit}` }),
    "GET /edits/edit-1/tracks/internal": internal,
    "GET /edits/edit-1/listings": fixtureJson("play-listings.json"),
    "PUT /edits/edit-1/tracks/production": null,
    "POST /edits/edit-1:commit": { id: "edit-1" },
    "GET /edits/edit-2/tracks/production": productionAfter,
    "DELETE /edits/edit-2": null,
    "DELETE /edits/edit-1": null,
  });

  it("puts the internal build on production with notes per listing language, commits, and reads it back", async () => {
    const play = new FakePlay(routes({ track: "production", releases: [{ name: "2.0.10", status: "completed", versionCodes: [String(CODE)] }] }));
    const log: string[] = [];
    await promoteAndroid(play, { version: "2.0.10", versionCode: CODE, notes: notesFrom(new Map([["en", "New cities."]])) }, (line) => log.push(line));
    // An answered commit: nothing about a lost reply or a review to send by hand.
    expect(log).toEqual([`committed production 2.0.10 / ${CODE}`, `production reads 2.0.10 / ${CODE} completed`]);
    expect(play.calls.find((call) => call.method === "PUT")?.body).toEqual({
      track: "production",
      releases: [{
        name: "2.0.10",
        versionCodes: [String(CODE)],
        status: "completed",
        releaseNotes: [
          { language: "pl-PL", text: "Poprawki błędów i ulepszenia." },
          { language: "en-GB", text: "New cities." },
          { language: "de-DE", text: "Fehlerbehebungen und Verbesserungen." },
          { language: "es-ES", text: "Corrección de errores y mejoras." },
        ],
      }],
    });
    expect(play.calls.map((call) => `${call.method} ${call.path}`)).toContain("POST /edits/edit-1:commit");
  });

  it("fails when production does not show the build after the commit -- a green commit is not proof", async () => {
    const play = new FakePlay(routes({ track: "production", releases: [{ name: "2.0.9", status: "completed", versionCodes: ["1790075578"] }] }));
    // What production does show is in the message.
    await expect(promoteAndroid(play, { version: "2.0.10", versionCode: CODE, notes: notesFrom(new Map()) }, () => {}))
      .rejects.toThrow(/^production does not show 2\.0\.10 .*1790075578/);
  });

  it.each<[string, PlayTrack, RegExp]>([
    ["holds it as a draft", { track: "production", releases: [{ name: "2.0.10", status: "draft", versionCodes: [String(CODE)] }] }, /does not show 2\.0\.10/],
    ["has no release at all", { track: "production" }, /after the commit: \[\]$/],
  ])("fails when production %s after the commit", async (_, after, message) => {
    const play = new FakePlay(routes(after));
    await expect(promoteAndroid(play, { version: "2.0.10", versionCode: CODE, notes: notesFrom(new Map()) }, () => {}))
      .rejects.toThrow(message);
  });

  it("says Play took the commit when production cannot be read afterwards", async () => {
    const play = new FakePlay({ ...routes(null), "GET /edits/edit-2/tracks/production": () => { throw new HttpError("https://play/x", 500, "backend error"); } });
    await expect(promoteAndroid(play, { version: "2.0.10", versionCode: CODE, notes: notesFrom(new Map()) }, () => {}))
      .rejects.toThrow(/^Play accepted the commit, but production could not be read: .*500.*look in the Play Console/);
  });

  it("finds the build among several internal releases, and accepts notes exactly as long as Play allows", async () => {
    const play = new FakePlay({
      ...routes({ track: "production", releases: [{ name: "2.0.10", status: "completed", versionCodes: [String(CODE)] }] }),
      "GET /edits/edit-1/tracks/internal": { track: "internal", releases: [{ name: "2.0.9", versionCodes: ["7"] }, ...internal.releases] },
    });
    await promoteAndroid(play, { version: "2.0.10", versionCode: CODE, notes: () => "x".repeat(500) }, () => {});
    expect(play.calls.map((call) => call.path)).toContain("/edits/edit-1:commit");
  });

  it.each([
    ["a 400 about something else", 400, "versionCode 5 has already been used"],
    ["another status naming the review flag", 403, "changesNotSentForReview is not permitted"],
  ])("does not commit a second time on %s", async (_, status, body) => {
    const play = new FakePlay({ ...routes(null), "POST /edits/edit-1:commit": () => { throw new HttpError("https://play/x:commit", status, body); } });
    await expect(promoteAndroid(play, { version: "2.0.10", versionCode: CODE, notes: notesFrom(new Map()) }, () => {})).rejects.toThrow(body);
    expect(play.writes().filter((call) => call.path.includes(":commit"))).toHaveLength(1);
  });

  it("refuses a code that never reached internal, and drops the edit uncommitted", async () => {
    const play = new FakePlay(routes(null));
    await expect(promoteAndroid(play, { version: "2.0.10", versionCode: 42, notes: notesFrom(new Map()) }, () => {})).rejects.toThrow(/not on the internal track/);
    expect(play.writes().map((call) => `${call.method} ${call.path}`)).toEqual(["POST /edits", "DELETE /edits/edit-1"]);
  });

  it("commits without sending for review when Play refuses to send it automatically, and says to send it by hand", async () => {
    // 2026-11-11, 2.0.17: with an update rejected (Broken Functionality), Play answers the commit with HTTP 400 "Changes
    // cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true".
    const refused = new HttpError("https://androidpublisher.googleapis.com/x:commit", 400,
      '{"error":{"code":400,"message":"Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true. Once committed, the changes in this edit can be sent for review from the Google Play Console UI.","status":"INVALID_ARGUMENT"}}');
    const play = new FakePlay({
      ...routes({ track: "production", releases: [{ name: "2.0.10", status: "completed", versionCodes: [String(CODE)] }] }),
      "POST /edits/edit-1:commit": () => { throw refused; },
      "POST /edits/edit-1:commit?changesNotSentForReview=true": { id: "edit-1" },
    });
    const log: string[] = [];
    await promoteAndroid(play, { version: "2.0.10", versionCode: CODE, notes: notesFrom(new Map()) }, (line) => log.push(line));
    expect(play.writes().map((call) => `${call.method} ${call.path}`)).toContain("POST /edits/edit-1:commit?changesNotSentForReview=true");
    expect(log.join("\n")).toMatch(/NOT SENT FOR REVIEW.*Play Console/);
  });

  it("keeps the failure it hit, and says so, when the edit cannot be dropped either", async () => {
    const warnings: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((line: string) => void warnings.push(line));
    const play = new FakePlay({ ...routes(null), "DELETE /edits/edit-1": () => { throw new Error("socket hang up"); } });
    await expect(promoteAndroid(play, { version: "2.0.10", versionCode: 42, notes: notesFrom(new Map()) }, () => {})).rejects.toThrow(/not on the internal track/);
    spy.mockRestore();
    expect(warnings).toEqual([expect.stringMatching(/edit-1.*socket hang up/)]);
  });

  it("refuses notes longer than Play allows, before touching production", async () => {
    const play = new FakePlay(routes(null));
    await expect(promoteAndroid(play, { version: "2.0.10", versionCode: CODE, notes: () => "x".repeat(501) }, () => {})).rejects.toThrow(/limit is 500/);
    expect(play.writes().some((call) => call.method === "PUT")).toBe(false);
  });

  describe("when the reply to the commit is lost", () => {
    const released = { track: "production", releases: [{ name: "2.0.10", status: "completed", versionCodes: [String(CODE)] }] };
    const before = { track: "production", releases: [{ name: "2.0.9", status: "completed", versionCodes: ["1790075578"] }] };
    const dropped = () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); };
    const unavailable = () => { throw new HttpError("https://play/x:commit", 503, "backend error"); };
    const promote = (play: FakePlay, log: string[] = []) =>
      promoteAndroid(play, { version: "2.0.10", versionCode: CODE, notes: notesFrom(new Map()) }, (line) => log.push(line));
    const commits = (play: FakePlay) => play.calls.filter((call) => call.path.includes(":commit")).length;

    it.each([["a dropped connection", dropped], ["a 503", unavailable]])("carries on after %s when production shows the version", async (_, lose) => {
      const play = new FakePlay({ ...routes(released), "POST /edits/edit-1:commit": lose });
      const log: string[] = [];
      await promote(play, log);
      expect(log.join("\n")).toMatch(/reply to the commit was lost.*carrying on/);
      expect(log.join("\n")).toContain("whether 2.0.10 was sent for review is unknown");
      expect(log.join("\n")).not.toContain("committed production");
      expect(commits(play)).toBe(1);
    });

    it("fails as unknown, never a second commit, when production does not show it", async () => {
      const play = new FakePlay({ ...routes(before), "POST /edits/edit-1:commit": dropped });
      await expect(promote(play)).rejects.toThrow(/reply to the commit was lost.*unknown: look in the Play Console before releasing again/);
      expect(commits(play)).toBe(1);
    });

    it("fails as unknown when production cannot be read either", async () => {
      const play = new FakePlay({ ...routes(null), "POST /edits/edit-1:commit": dropped, "GET /edits/edit-2/tracks/production": dropped });
      await expect(promote(play)).rejects.toThrow(/reply to the commit was lost.*could not be read.*unknown: look in the Play Console/);
    });

    it("leaves a 4xx the plain refusal it is", async () => {
      const play = new FakePlay({ ...routes(released), "POST /edits/edit-1:commit": () => { throw new HttpError("https://play/x:commit", 403, "forbidden"); } });
      await expect(promote(play)).rejects.toThrow(/^HTTP 403/);
    });

    it("still says to send it by hand when the reply lost was to the commit held back from review", async () => {
      const play = new FakePlay({
        ...routes(released),
        "POST /edits/edit-1:commit": () => { throw new HttpError("https://play/x:commit", 400, "set changesNotSentForReview to true"); },
        "POST /edits/edit-1:commit?changesNotSentForReview=true": dropped,
      });
      const log: string[] = [];
      await promote(play, log);
      expect(log.join("\n")).toContain("NOT SENT FOR REVIEW");
      expect(commits(play)).toBe(2);
    });
  });
});

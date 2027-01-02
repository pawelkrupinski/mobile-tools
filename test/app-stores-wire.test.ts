import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ascDocument, ascIncluded, ascList, listingLanguages, playEditId, playTrack, playTracks, relatedIds } from "../src/app-stores/wire.js";
import { field, isObject, listField, requiredText, textField } from "../src/host/json.js";
import { playClient } from "./kinowo.js";
import { fixtureJson } from "./mobile-release/fakes.js";

describe("reading values of unknown shape", () => {
  it("knows an object from what is not one", () => {
    expect([{}, [], null, undefined, "a", 1].map(isObject)).toEqual([true, true, false, false, false, false]);
    expect(field(null, "a")).toBeUndefined();
    expect(field({ a: 1 }, "a")).toBe(1);
  });

  it("reads text and lists only where they are text and lists", () => {
    expect([textField({ a: "x" }, "a"), textField({ a: 1 }, "a")]).toEqual(["x", undefined]);
    expect([listField({ a: [1] }, "a"), listField({ a: "x" }, "a"), listField(null, "a")]).toEqual([[1], [], []]);
  });

  it("names what lacks a text it cannot do without", () => {
    expect(requiredText({ id: "7" }, "id", "the edit")).toBe("7");
    for (const value of [{}, { id: "" }, { id: 7 }, null]) expect(() => requiredText(value, "id", "the edit")).toThrow("the edit has no id");
  });
});

describe("App Store Connect's answers", () => {
  it("reads a list, and refuses an answer without one", () => {
    expect(ascList({ data: [] })).toEqual([]);
    expect(ascList({ data: [{ id: "1", attributes: { a: 1 }, relationships: "none" }] })).toEqual([{ id: "1", attributes: { a: 1 }, relationships: {} }]);
    for (const answer of [null, {}, { data: {} }, { errors: [] }]) expect(() => ascList(answer)).toThrow("App Store Connect answered without a list");
    expect(() => ascList({ data: [{}] })).toThrow("a resource App Store Connect answered with has no id");
    expect(ascIncluded({ data: [] })).toEqual([]);
    expect(ascIncluded({ included: [{ id: "2" }] })).toEqual([{ id: "2", attributes: {}, relationships: {} }]);
    expect(ascDocument({ data: { id: "3" } }).id).toBe("3");
  });

  it("reads the ids of a to-one and a to-many relationship", () => {
    const resource = ascDocument({ data: { id: "1", relationships: { one: { data: { id: "a" } }, many: { data: [{ id: "b" }, {}, { id: "c" }] }, none: { data: null } } } });
    expect([relatedIds(resource, "one"), relatedIds(resource, "many"), relatedIds(resource, "none"), relatedIds(resource, "missing")]).toEqual([["a"], ["b", "c"], [], []]);
  });
});

describe("Google Play's answers", () => {
  it("reads the tracks it really answers with, keeping what the lane does not read", () => {
    const recorded = fixtureJson("play-tracks.json");
    expect(playTracks(recorded)).toMatchObject(field(recorded, "tracks") as object);
    expect(playTracks({})).toEqual([]);
    expect(() => playTracks(null)).toThrow("Google Play answered without its tracks");
  });

  it("reads a track with no releases as one with none, and refuses what is no track", () => {
    expect(playTrack({ track: "production" })).toEqual({ track: "production", releases: [] });
    expect(playTrack({})).toEqual({ track: "", releases: [] });
    expect(playTrack({ track: "internal", releases: [{}] })).toEqual({ track: "internal", releases: [{ versionCodes: [] }] });
    expect(playTrack({ releases: [{ name: "2.0", status: "draft", userFraction: 1 }] }).releases).toEqual([{ name: "2.0", status: "draft", versionCodes: [] }]);
    expect(() => playTrack(null)).toThrow("Google Play answered without a track");
    expect(() => playTrack({ releases: [{ versionCodes: [1] }] })).toThrow("a versionCodes entry that is not text");
  });

  it("reads an edit's id and the listings' languages, and refuses one without", () => {
    expect(playEditId({ id: "e1" })).toBe("e1");
    expect(() => playEditId({})).toThrow("the edit Google Play opened has no id");
    expect(listingLanguages(fixtureJson("play-listings.json"))).toEqual(["pl-PL", "en-GB", "de-DE", "es-ES"]);
    expect(() => listingLanguages({ listings: [{}] })).toThrow("a Play listing has no language");
  });
});

describe("signing in to Google Play", () => {
  const KEY = { client_email: "lane@example.test", private_key: generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey, token_uri: "https://oauth.example.test/token" };
  const token = (stored: object, answer: object) =>
    playClient(async () => JSON.stringify(stored), async () => ({ status: 200, headers: new Headers(), body: JSON.stringify(answer) })).token();

  it("answers with the token endpoint's access token", async () => {
    expect(await token(KEY, { access_token: "t" })).toBe("t");
  });

  it("names the field the service account key lacks", async () => {
    await expect(token({ ...KEY, token_uri: undefined }, { access_token: "t" })).rejects.toThrow("the Play service account key has no token_uri");
  });

  it("refuses an answer without an access token", async () => {
    await expect(token(KEY, { error: "no" })).rejects.toThrow("the token endpoint answered without an access_token");
  });
});

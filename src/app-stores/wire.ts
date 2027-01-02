/**
 * What the stores' answers hold, read field by field. An answer without the part a release decides on is no answer: it
 * throws, never reads as "nothing there".
 */
import { field, isObject, listField, requiredText, textField, type JsonObject } from "../host/json.js";
import type { PlayRelease, PlayTrack } from "./clients.js";
import type { PlayEditId } from "../ids.js";

const ASC = "App Store Connect";

export interface AscResource {
  readonly id: string;
  readonly attributes: JsonObject;
  readonly relationships: JsonObject;
}

const objectField = (value: unknown, key: string): JsonObject => {
  const found = field(value, key);
  return isObject(found) ? found : {};
};

const ascResource = (value: unknown): AscResource => ({
  id: requiredText(value, "id", `a resource ${ASC} answered with`),
  attributes: objectField(value, "attributes"),
  relationships: objectField(value, "relationships"),
});

/** A list answer's resources; throws when there is no list at all. */
export function ascList(json: unknown): AscResource[] {
  const data = field(json, "data");
  if (!Array.isArray(data)) throw new Error(`${ASC} answered without a list`);
  return data.map(ascResource);
}

/** The resources a list answer carries beside its own (`include=`). */
export const ascIncluded = (json: unknown): AscResource[] => listField(json, "included").map(ascResource);

/** The one resource a document answers with. */
export const ascDocument = (json: unknown): AscResource => ascResource(field(json, "data"));

/** The ids a relationship of `resource` names: a to-one reference or a to-many list. */
export function relatedIds(resource: AscResource, name: string): string[] {
  const data = field(resource.relationships[name], "data");
  const references = Array.isArray(data) ? data : [data];
  return references.flatMap((reference) => textField(reference, "id") ?? []);
}

export const playEditId = (json: unknown): PlayEditId => requiredText(json, "id", "the edit Google Play opened");

const textsOf = (value: unknown, key: string): string[] =>
  listField(value, key).map((item) => {
    if (typeof item !== "string") throw new Error(`Google Play answered with a ${key} entry that is not text`);
    return item;
  });

const playRelease = (json: unknown): PlayRelease => ({
  name: textField(json, "name"),
  status: textField(json, "status"),
  versionCodes: textsOf(json, "versionCodes"),
});

// Google leaves an empty list out, so an absent `releases` is a track with none.
export const playTrack = (json: unknown): PlayTrack => {
  if (!isObject(json)) throw new Error("Google Play answered without a track");
  return { track: textField(json, "track") ?? "", releases: listField(json, "releases").map(playRelease) };
};

export const playTracks = (json: unknown): PlayTrack[] => {
  if (!isObject(json)) throw new Error("Google Play answered without its tracks");
  return listField(json, "tracks").map(playTrack);
};

export const listingLanguages = (json: unknown): string[] => listField(json, "listings").map((listing) => requiredText(listing, "language", "a Play listing"));

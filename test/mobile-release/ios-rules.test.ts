import { describe, expect, it } from "vitest";
import { HttpError } from "../../src/host/failures.js";
import { deliveryUuid, describeIosPlan, existingBuild, iosStateFrom, planIosVersion, submitIos, syncPrivacyPolicyUrls, waitForBuild, type IosSubmission } from "../../src/mobile-release/ios.js";
import { ascVersions, FakeAsc, fixtureJson, noSleep, type Route } from "./fakes.js";

const APP = "123";
const BUILD = "e352007c-db06-4c71-9d33-a9a5aab21183";
const VERSIONS = `GET /v1/apps/${APP}/appStoreVersions?filter[platform]=IOS&limit=50`;
const DRAFTS = `GET /v1/reviewSubmissions?filter[app]=${APP}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW`;
const OPEN = `GET /v1/reviewSubmissions?filter[app]=${APP}&filter[platform]=IOS&filter[state]=WAITING_FOR_REVIEW,IN_REVIEW`;
const APP_INFOS = `GET /v1/apps/${APP}/appInfos?include=appInfoLocalizations`;
const validBuild = fixtureJson("asc-build.json");

/** Records the sleeps and the lines of a run. */
function paced() {
  const slept: number[] = [];
  const lines: string[] = [];
  return { slept, lines, pace: { sleep: async (ms: number) => void slept.push(ms), log: (line: string) => lines.push(line) } };
}
const pending = (state: string, version = "2.0.10") =>
  iosStateFrom(ascVersions(["p", version, state, "2026-09-25"], ["old", "2.0.9", "READY_FOR_SALE", "2026-09-20"]));

describe("the state of the one unreleased record", () => {
  it.each(["PREPARE_FOR_SUBMISSION", "READY_FOR_REVIEW", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"])("%s is edited where it is", (state) => {
    expect(planIosVersion(pending(state), "2.0.10")).toMatchObject({ kind: "reuse", cancelReview: false });
  });

  it.each(["WAITING_FOR_REVIEW", "IN_REVIEW"])("%s has its review cancelled first", (state) => {
    expect(planIosVersion(pending(state), "2.0.10")).toMatchObject({ kind: "reuse", cancelReview: true });
  });

  it.each(["PENDING_DEVELOPER_RELEASE", "PENDING_APPLE_RELEASE", "PROCESSING_FOR_APP_STORE", "PROCESSING_FOR_DISTRIBUTION", "ACCEPTED"])("%s is approved: it counts as released and stops the lane", (state) => {
    expect(pending(state).released).toContain("2.0.10");
    expect(() => planIosVersion(pending(state), "2.0.11")).toThrow("approved but not live");
  });

  it("is read from appVersionState where appStoreState is gone", () => {
    const state = iosStateFrom({ data: [{ id: "a", attributes: { versionString: "2.0.10", appVersionState: "REJECTED" } }] });
    expect(state.pending).toEqual({ id: "a", versionString: "2.0.10", state: "REJECTED", createdDate: "" });
  });

  it("orders the records newest first, whatever order they come in", () => {
    const dated = (...dates: string[]) => iosStateFrom(ascVersions(...dates.map((date, i): [string, string, string, string] => [`id${i}`, date, "READY_FOR_SALE", date]))).released;
    expect(dated("2026-02", "2026-03", "2026-01")).toEqual(["2026-03", "2026-02", "2026-01"]);
    expect(dated("2026-01", "2026-02", "2026-03")).toEqual(["2026-03", "2026-02", "2026-01"]);
    const ties = iosStateFrom(ascVersions(["a", "1", "READY_FOR_SALE", "2026-01"], ["b", "2", "READY_FOR_SALE", "2026-01"]));
    expect(ties.records.map((record) => record.id)).toEqual(["a", "b"]);
  });

  it("refuses a version the store has already released", () => {
    const released = iosStateFrom(ascVersions(["old", "2.0.9", "READY_FOR_SALE", "2026-09-20"]));
    expect(() => planIosVersion(released, "2.0.9")).toThrow("iOS 2.0.9 is already released");
  });
});

describe("the plan for the version record, in words", () => {
  it.each([
    ["PREPARE_FOR_SUBMISSION", "2.0.10", "reuse PREPARE_FOR_SUBMISSION record 2.0.10"],
    ["REJECTED", "2.0.11", "reuse REJECTED record 2.0.10, renamed 2.0.10 → 2.0.11"],
    ["IN_REVIEW", "2.0.10", "cancel the review of IN_REVIEW record 2.0.10"],
  ])("%s, releasing %s", (state, version, words) => {
    expect(describeIosPlan(planIosVersion(pending(state), version), version)).toBe(words);
  });

  it("creates one when none is open", () => {
    expect(describeIosPlan({ kind: "create" }, "2.0.10")).toBe("create App Store version 2.0.10");
  });
});

it("takes the delivery id with any space before it, or none", () => {
  expect([deliveryUuid(`Delivery UUID:${BUILD}`), deliveryUuid(`Delivery UUID:   ${BUILD}`)]).toEqual([BUILD, BUILD]);
});

describe("waiting for Apple to process a build", () => {
  const BUILD_PATH = `GET /v1/builds/${BUILD}`;
  const wait = (answer: Route) => {
    const run = paced();
    const asc = new FakeAsc({ [BUILD_PATH]: answer });
    return { ...run, asc, done: waitForBuild(asc, BUILD, run.pace) };
  };
  const build = (attributes: Record<string, unknown>) => ({ data: { attributes } });

  it("asks every 30 seconds for half an hour, then gives up saying so", async () => {
    const { done, slept, asc, lines } = wait(build({ processingState: "PROCESSING" }));
    await expect(done).rejects.toThrow(`gave up waiting for build ${BUILD} to finish processing after 30 min`);
    expect(asc.calls).toHaveLength(61);
    expect(slept).toEqual(Array<number>(60).fill(30_000));
    expect(lines[0]).toBe(`build ${BUILD} PROCESSING`);
  });

  it("says a listed build without a processing state is not there yet", async () => {
    const { done, lines } = wait((_: unknown, hit: number) => (hit === 1 ? { data: {} } : validBuild));
    await done;
    expect(lines).toEqual([`build ${BUILD} listed, no processing state yet`]);
  });

  it.each([
    [{ processingState: "VALID", expired: true }, `build ${BUILD} has expired`],
    [{ processingState: "FAILED" }, `build ${BUILD} is FAILED`],
    [{ processingState: "INVALID" }, `build ${BUILD} is INVALID`],
  ])("stops on %o", async (attributes, why) => {
    await expect(wait(build(attributes)).done).rejects.toThrow(why);
  });

  it.each([
    new HttpError("/v1/builds", 403, "forbidden"),
    Object.assign(new Error("no HTTP answer"), { status: 404 }),
  ])("passes on a failure that is not Apple saying 404 (%s)", async (failure) => {
    const { done, slept } = wait(() => {
      throw failure;
    });
    await expect(done).rejects.toBe(failure);
    expect(slept).toEqual([]);
  });
});

it("finds no build to resume among expired and refused ones", async () => {
  const path = `GET /v1/builds?filter[app]=${APP}&filter[preReleaseVersion.version]=2.0.9&sort=-uploadedDate&limit=10`;
  const build = (id: string, attributes: Record<string, unknown>) => ({ id, attributes });
  const unusable = [build("a", { expired: true, processingState: "VALID" }), build("b", { processingState: "FAILED" }), build("c", { processingState: "INVALID" })];
  expect(await existingBuild(new FakeAsc({ [path]: { data: unusable } }), APP, "2.0.9")).toBeNull();
  expect(await existingBuild(new FakeAsc({ [path]: { data: [...unusable, build("d", { processingState: "PROCESSING" })] } }), APP, "2.0.9")).toBe("d");
});

const submission: IosSubmission = { appId: APP, privacyPolicyUrls: {}, version: "2.0.10", buildId: BUILD, notes: (locale) => `notes ${locale}`, overwriteNotes: false };
const item = (version: string) => ({ data: [{ id: "i", relationships: { appStoreVersion: { data: { id: version } } } }] });
const localization = (id: string, locale: string, whatsNew: string | null) => ({ id, attributes: { locale, whatsNew } });

/** The routes of a submission over a draft record `v` at 2.0.10 and a review submission `sub` that holds it. */
const draftRoutes = (over: Record<string, Route> = {}): Record<string, Route> => ({
  [`GET /v1/builds/${BUILD}`]: validBuild,
  [VERSIONS]: ascVersions(["v", "2.0.10", "PREPARE_FOR_SUBMISSION", "2026-09-25"]),
  "PATCH /v1/appStoreVersions/v/relationships/build": null,
  "GET /v1/appStoreVersions/v/appStoreVersionLocalizations": { data: [] },
  [DRAFTS]: { data: [{ id: "sub" }] },
  "GET /v1/reviewSubmissions/sub/items?include=appStoreVersion": item("v"),
  "PATCH /v1/reviewSubmissions/sub": null,
  "GET /v1/appStoreVersions/v": { data: { id: "v", attributes: { appStoreState: "WAITING_FOR_REVIEW" } } },
  ...over,
});

describe("submitting over the version record", () => {
  it("says each step", async () => {
    const run = paced();
    const asc = new FakeAsc(draftRoutes({
      [VERSIONS]: ascVersions(["v", "2.0.9", "REJECTED", "2026-09-25"]),
      "PATCH /v1/appStoreVersions/v": null,
      "GET /v1/appStoreVersions/v/appStoreVersionLocalizations": { data: [localization("l", "pl", "  ")] },
      "PATCH /v1/appStoreVersionLocalizations/l": null,
    }));
    await submitIos(asc, submission, run.pace);
    expect(run.lines).toEqual([
      `build ${BUILD} VALID`,
      "renamed 2.0.9 → 2.0.10",
      "build attached to 2.0.10",
      "whatsNew[pl] set",
      "reusing draft review submission sub",
      "submitted for review (submission sub); version is WAITING_FOR_REVIEW",
    ]);
  });

  it("says a record it had to create", async () => {
    const run = paced();
    const asc = new FakeAsc(draftRoutes({ [VERSIONS]: { data: [] }, "POST /v1/appStoreVersions": { data: { id: "v" } } }));
    await submitIos(asc, submission, run.pace);
    expect(run.lines).toContain("created App Store version 2.0.10 (v)");
  });

  it("replaces written notes only when notes were given", async () => {
    const localizations = { data: [localization("a", "pl", "Kept."), localization("b", "en-GB", null)] };
    const written = async (overwriteNotes: boolean) => {
      const asc = new FakeAsc(draftRoutes({
        "GET /v1/appStoreVersions/v/appStoreVersionLocalizations": localizations,
        "PATCH /v1/appStoreVersionLocalizations/a": null,
        "PATCH /v1/appStoreVersionLocalizations/b": null,
      }));
      await submitIos(asc, { ...submission, overwriteNotes }, paced().pace);
      return asc.writes().map((call) => call.path).filter((path) => path.includes("Localizations"));
    };
    expect(await written(false)).toEqual(["/v1/appStoreVersionLocalizations/b"]);
    expect(await written(true)).toEqual(["/v1/appStoreVersionLocalizations/a", "/v1/appStoreVersionLocalizations/b"]);
  });

  it("adds the version to a draft submission that holds another", async () => {
    const asc = new FakeAsc(draftRoutes({ "GET /v1/reviewSubmissions/sub/items?include=appStoreVersion": item("other"), "POST /v1/reviewSubmissionItems": { data: { id: "n" } } }));
    await submitIos(asc, submission, paced().pace);
    expect(asc.writes().map((call) => call.path)).toContain("/v1/reviewSubmissionItems");
  });

  it("says the state could not be read when the reply to sending was lost too", async () => {
    const asc = new FakeAsc(draftRoutes({
      "PATCH /v1/reviewSubmissions/sub": () => {
        throw new HttpError("/v1/reviewSubmissions/sub", 502, "bad gateway");
      },
      "GET /v1/appStoreVersions/v": () => {
        throw new Error("offline");
      },
    }));
    await expect(submitIos(asc, submission, paced().pace)).rejects.toThrow('the version reads "unreadable: offline"');
  });

  it("leaves a review with nothing pending alone to create the record", async () => {
    const asc = new FakeAsc(draftRoutes({ [VERSIONS]: { data: [] }, "POST /v1/appStoreVersions": { data: { id: "v" } } }));
    expect(await submitIos(asc, submission, paced().pace)).toBe("sub");
    expect(asc.calls.some((call) => call.path === "/v1/appStoreVersions/v/build")).toBe(false);
  });

  it.each([
    new HttpError("/v1/reviewSubmissionItems", 500, "oops"),
    Object.assign(new Error("no HTTP answer"), { status: 409 }),
  ])("passes on an item failure that is not Apple's 409 as it is (%s)", async (failure) => {
    const asc = new FakeAsc(draftRoutes({
      "GET /v1/reviewSubmissions/sub/items?include=appStoreVersion": { data: [] },
      "POST /v1/reviewSubmissionItems": () => {
        throw failure;
      },
    }));
    await expect(submitIos(asc, submission, paced().pace)).rejects.toBe(failure);
  });

  /** A record in review under `version`, holding build `attached`, whose review leaves when `leaves`. */
  const inReview = (version: string, attached: string, leaves = true) => draftRoutes({
    [VERSIONS]: ascVersions(["v", version, "IN_REVIEW", "2026-09-25"]),
    "GET /v1/appStoreVersions/v/build": { data: { id: attached } },
    [OPEN]: { data: [{ id: "old" }] },
    "PATCH /v1/reviewSubmissions/old": null,
    "PATCH /v1/appStoreVersions/v": null,
    "GET /v1/appStoreVersions/v": { data: { id: "v", attributes: { appStoreState: leaves ? "DEVELOPER_REJECTED" : "IN_REVIEW" } } },
  });

  it("cancels the open review submission", async () => {
    const run = paced();
    const asc = new FakeAsc(inReview("2.0.10", "older"));
    await submitIos(asc, submission, run.pace);
    expect(asc.writes()[0]).toEqual({ method: "PATCH", path: "/v1/reviewSubmissions/old", body: { data: { type: "reviewSubmissions", id: "old", attributes: { canceled: true } } } });
    expect(run.lines).toContain("cancelling review submission old");
    expect(run.slept).toEqual([]);
  });

  it("cancels the review of another version even with this very build on it", async () => {
    const asc = new FakeAsc(inReview("2.0.9", BUILD));
    expect(await submitIos(asc, submission, paced().pace)).toBe("sub");
    expect(asc.writes()[0]?.path).toBe("/v1/reviewSubmissions/old");
  });

  it("gives up after three minutes when the record does not leave review", async () => {
    const run = paced();
    const asc = new FakeAsc(inReview("2.0.10", "older", false));
    await expect(submitIos(asc, submission, run.pace)).rejects.toThrow("gave up waiting for 2.0.10 to leave review after 3 min");
    expect(run.slept).toEqual(Array<number>(36).fill(5_000));
  });
});

describe("the privacy policy links", () => {
  const urls = { pl: "https://example.test/pl" };
  const infos = (attributes: Record<string, unknown>) => ({
    data: [{ id: "info", attributes, relationships: { appInfoLocalizations: { data: [{ id: "l" }] } } }],
    included: [{ id: "l", attributes: { locale: "pl" } }, { id: "unrelated", attributes: { locale: "pl" } }],
  });

  it("asks nothing when the product has none", async () => {
    const asc = new FakeAsc({});
    await syncPrivacyPolicyUrls(asc, { id: APP, urls: {} }, { sleep: noSleep, log: () => {} });
    expect(asc.calls).toEqual([]);
  });

  it.each(["state", "appStoreState"])("finds the editable app info by its %s, and changes only its own localizations", async (attribute) => {
    const run = paced();
    const asc = new FakeAsc({ [APP_INFOS]: infos({ [attribute]: "PREPARE_FOR_SUBMISSION" }), "PATCH /v1/appInfoLocalizations/l": null });
    await syncPrivacyPolicyUrls(asc, { id: APP, urls }, run.pace);
    expect(asc.writes().map((call) => call.path)).toEqual(["/v1/appInfoLocalizations/l"]);
    expect(run.lines).toEqual(["privacyPolicyUrl[pl] → https://example.test/pl"]);
  });
});

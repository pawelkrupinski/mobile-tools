import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HttpRequest } from "../../src/host/http.js";
import { iosReleaseState, storeReaders } from "../../src/mobile/stores.js";
import { KINOWO } from "../kinowo.js";
import { dnsFailure } from "./errors.js";

afterEach(() => vi.useRealTimers());

const encoding = { privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } } as const;
const VAULT: Readonly<Record<string, string>> = {
  APP_STORE_KEY_ID: "KEY",
  APP_STORE_ISSUER_ID: "issuer",
  APP_STORE_KEY_P8: generateKeyPairSync("ec", { namedCurve: "P-256", ...encoding }).privateKey,
  PLAY_SERVICE_ACCOUNT_JSON: JSON.stringify({
    client_email: "lane@example.test",
    private_key: generateKeyPairSync("rsa", { modulusLength: 2048, ...encoding }).privateKey,
    token_uri: "https://oauth.example.test/token",
  }),
};

describe("both stores of a product", () => {
  it("are read as its app and its package, with its keys", async () => {
    const asked: string[] = [];
    const readers = storeReaders(KINOWO, async (name) => VAULT[name] ?? "", async (url: string, init: HttpRequest) => {
      asked.push(`${init.method ?? "GET"} ${url.replace(/^https:\/\/[^/]+/, "")}`);
      const body = url.includes("oauth") ? { access_token: "t" } : url.includes("appStoreVersions") ? { data: [] } : { id: "e1", releases: [] };
      return { status: 200, headers: new Headers(), body: JSON.stringify(body) };
    });
    const nothing = { error: null, liveVersion: null, liveExtra: null, pending: null };
    expect(await readers.ios()).toEqual(nothing);
    expect(await readers.android()).toEqual(nothing);
    const play = "/androidpublisher/v3/applications/net.pawel.kinowo/edits";
    expect(asked).toEqual(["GET /v1/apps/6792566321/appStoreVersions?limit=10", "POST /token", `POST ${play}`, `GET ${play}/e1/tracks/production`]);
  });
});

describe("a store read", () => {
  it("waits on the real clock before it tries again", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const state = iosReleaseState(async () => {
      if (++calls === 1) throw dnsFailure();
      return { data: [] };
    }, { id: "1", bundleId: "dev.example.App" });
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await state).toMatchObject({ error: null });
  });

  it("puts a version without a creation date last, wherever Apple lists it", async () => {
    const dated = { attributes: { versionString: "2.0", appStoreState: "READY_FOR_SALE", createdDate: "2026-09-01" } };
    const state = await iosReleaseState(async () => ({ data: [dated, { attributes: { versionString: "1.0" } }] }), { id: "1", bundleId: "dev.example.App" });
    expect(state).toMatchObject({ liveVersion: "2.0", pending: null });
  });
});

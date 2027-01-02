/**
 * The App Store Connect and Google Play Developer API clients: the /mobile page reads each store's
 * live state through them, and the release lane (src/mobile-release) ships through them.
 */
import { createPrivateKey, sign } from "node:crypto";
import type { HttpClient, HttpRequest } from "../host/http.js";
import { systemClock } from "../host/system.js";
import type { IosApp, SecretNames } from "../config.js";
import { field, listField, requiredText, textField } from "../host/json.js";
import type { AscAppId, AscIssuerId, AscKeyId } from "../ids.js";
import type { Secrets } from "./vault.js";
import { withNetworkRetries } from "./network.js";

export const ASC_BASE = "https://api.appstoreconnect.apple.com";
export const playBase = (packageName: string): string => `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}`;
const REQUEST_TIMEOUT_MS = 20_000;

export type Sleep = (ms: number) => Promise<void>;

/** The parsed JSON answer; null for an empty 2xx body (a 204 relationship PATCH, a Play edit DELETE). */
async function requestJson(http: HttpClient, url: string, init: Omit<HttpRequest, "timeoutMs">): Promise<unknown> {
  const response = await http(url, { ...init, timeoutMs: REQUEST_TIMEOUT_MS });
  return response.body.trim() ? (JSON.parse(response.body) as unknown) : null;
}

/** The headers and body for a JSON write, or neither for a bodiless call. */
function jsonBody(body: unknown): Pick<HttpRequest, "headers" | "body"> {
  return body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

const b64u = (data: string | Buffer): string => Buffer.from(data).toString("base64url");

/**
 * A ~18-minute ES256 JWT for App Store Connect. `ieee-p1363` makes node emit the raw r||s (32 bytes
 * each) Apple requires -- the default DER encoding is rejected outright.
 */
export function ascToken(keyId: AscKeyId, issuerId: AscIssuerId, pem: string, nowSeconds: number): string {
  const header = b64u(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
  const claims = b64u(JSON.stringify({ iss: issuerId, iat: nowSeconds, exp: nowSeconds + 1100, aud: "appstoreconnect-v1" }));
  const input = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(input), { key: createPrivateKey(pem), dsaEncoding: "ieee-p1363" });
  return `${input}.${b64u(signature)}`;
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** App Store Connect: reads for the dashboard, writes for the release lane (src/mobile-release). */
export interface AscApi {
  readonly get: (path: string) => Promise<unknown>;
  readonly send: (method: HttpMethod, path: string, body?: unknown) => Promise<unknown>;
}

/**
 * `asc` with its READS retried through a transient network failure: a release polls Apple for up to
 * half an hour while a build processes, and one DNS or ECONNRESET blip there aborted the whole
 * release after the upload. Writes are NOT retried -- a request that timed out may have landed, and
 * creating a version or a review submission twice is not a blip.
 */
export function retryingReads(asc: AscApi, sleep: Sleep): AscApi {
  return { get: (path) => withNetworkRetries(() => asc.get(path), sleep), send: asc.send };
}

/** App Store Connect, signing a fresh token per call from the key in the Touch ID vault. */
export function ascApi(secrets: Secrets, names: SecretNames, http: HttpClient, now: () => number = systemClock): AscApi {
  const send = async (method: HttpMethod, path: string, body?: unknown) => {
    const keyId = await secrets(names.ascKeyId);
    const issuerId = await secrets(names.ascIssuerId);
    const pem = await secrets(names.ascKey);
    const token = ascToken(keyId, issuerId, pem, Math.floor(now() / 1000));
    const { headers, body: payload } = jsonBody(body);
    return requestJson(http, `${ASC_BASE}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, body: payload });
  };
  return { get: (path) => send("GET", path), send };
}
/** A release as a Play track lists it. */
export interface PlayRelease {
  readonly name?: string;
  readonly status?: string;
  readonly versionCodes?: readonly string[];
}

/** One Play track, as an edit reads it. */
export interface PlayTrack {
  readonly track: string;
  readonly releases?: readonly PlayRelease[];
}

export interface PlayApi {
  token(): Promise<string>;
  get(path: string, token: string): Promise<unknown>;
  send(method: HttpMethod, path: string, token: string, body?: unknown): Promise<unknown>;
}

interface PlayCredentials {
  readonly client_email: string;
  readonly private_key: string;
  readonly token_uri: string;
}

/** The service-account assertion Google exchanges for an access token (RS256). */
export function playAssertion(credentials: PlayCredentials, nowSeconds: number): string {
  const header = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64u(JSON.stringify({
    iss: credentials.client_email,
    scope: "https://www.googleapis.com/auth/androidpublisher",
    aud: credentials.token_uri,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  }));
  const input = `${header}.${claims}`;
  return `${input}.${b64u(sign("sha256", Buffer.from(input), createPrivateKey(credentials.private_key)))}`;
}

/** A bodiless POST (opening an edit, committing one) still sends "" -- Google 411s a POST with no Content-Length. */
export function playPayload(method: string, payload: string | undefined): string | undefined {
  return payload ?? (method === "POST" ? "" : undefined);
}

/** The app a Play client talks about, and the vault key of its service account. */
export interface PlayTarget {
  readonly packageName: string;
  readonly serviceAccountName: string;
}

const playCredentials = (json: unknown): PlayCredentials => {
  const what = "the Play service account key";
  return {
    client_email: requiredText(json, "client_email", what),
    private_key: requiredText(json, "private_key", what),
    token_uri: requiredText(json, "token_uri", what),
  };
};

/** The Play Developer API through the service account in the Touch ID vault. */
export function playClient(secrets: Secrets, target: PlayTarget, http: HttpClient, now: () => number = systemClock): PlayApi {
  const base = playBase(target.packageName);
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  return {
    async token() {
      const stored: unknown = JSON.parse(await secrets(target.serviceAccountName));
      const credentials = playCredentials(stored);
      const assertion = playAssertion(credentials, Math.floor(now() / 1000));
      const answer = await requestJson(http, credentials.token_uri, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${assertion}`,
      });
      const accessToken = textField(answer, "access_token");
      if (!accessToken) throw new Error("the token endpoint answered without an access_token");
      return accessToken;
    },
    get: (path, token) => requestJson(http, `${base}${path}`, { headers: auth(token) }),
    send: (method, path, token, body) => {
      const { headers, body: payload } = jsonBody(body);
      return requestJson(http, `${base}${path}`, { method, headers: { ...auth(token), ...headers }, body: playPayload(method, payload) });
    },
  };
}

/** App Store Connect has no app under this bundle id: the product is not in the store yet. */
export class NoStoreAppError extends Error {}

/** The app's App Store Connect id: the configured one, else looked up by bundle id. */
export async function iosAppId(asc: Pick<AscApi, "get">, app: Pick<IosApp, "id" | "bundleId">): Promise<AscAppId> {
  if (app.id) return app.id;
  const found = await asc.get(`/v1/apps?filter[bundleId]=${encodeURIComponent(app.bundleId)}`);
  // Apple's filter matches prefixes too.
  const match = listField(found, "data").find((candidate) => textField(field(candidate, "attributes"), "bundleId") === app.bundleId);
  if (!match) throw new NoStoreAppError(`App Store Connect has no app with bundle id ${app.bundleId} yet`);
  return requiredText(match, "id", `the app ${app.bundleId} App Store Connect answered with`);
}

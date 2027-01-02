import { generateKeyPairSync } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { iosAppId } from "../src/app-stores/clients.js";
import { BINARY_REPLACED_MESSAGE, SECRETS_BIN, vaultSecrets as secretsOf } from "../src/app-stores/vault.js";
import type { CommandOptions, CommandResult } from "../src/host/exec.js";
import type { HttpRequest } from "../src/host/http.js";
import { ascApi, playClient, vaultSecrets } from "./kinowo.js";

const pem = (type: "rsa" | "ec") => {
  const encoding = { privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } } as const;
  return type === "rsa"
    ? generateKeyPairSync("rsa", { modulusLength: 2048, ...encoding }).privateKey
    : generateKeyPairSync("ec", { namedCurve: "P-256", ...encoding }).privateKey;
};
const NOW_MS = 1_800_000_000_500;

/** What a store is sent, each request answered with `body`. */
function store(body: (url: string) => string = () => "{}") {
  const sent: ({ url: string } & HttpRequest)[] = [];
  const http = async (url: string, init: HttpRequest) => {
    sent.push({ url, ...init });
    return { status: 200, headers: new Headers(), body: body(url) };
  };
  return { sent, http };
}
const claims = (jwt: string): unknown => JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString());

describe("what App Store Connect is sent", () => {
  const key = pem("ec");
  const asc = (http: ReturnType<typeof store>["http"]) => ascApi(async (name) => (name === "APP_STORE_KEY_P8" ? key : name), http, () => NOW_MS);

  it("is a GET with the token alone for a read, and JSON saying so for a write", async () => {
    const { sent, http } = store();
    await asc(http).get("/v1/apps");
    await asc(http).send("PATCH", "/v1/x", { data: 1 });
    expect(sent.map(({ method, headers, body }) => ({ method, headers, body }))).toEqual([
      { method: "GET", headers: { Authorization: expect.stringMatching(/^Bearer /) as unknown }, body: undefined },
      { method: "PATCH", headers: { Authorization: expect.stringMatching(/^Bearer /) as unknown, "Content-Type": "application/json" }, body: '{"data":1}' },
    ]);
  });

  it("reads an answer with nothing but a newline in it as no answer", async () => {
    expect(await asc(store(() => "\n").http).send("PATCH", "/v1/x")).toBeNull();
  });
});

describe("what Google Play is sent", () => {
  const KEY = { client_email: "lane@example.test", private_key: pem("rsa"), token_uri: "https://oauth.example.test/token" };
  const client = (http: ReturnType<typeof store>["http"]) => playClient(async () => JSON.stringify(KEY), http, () => NOW_MS);

  it("asks for a publisher token with a form-encoded assertion dated now", async () => {
    const { sent, http } = store(() => '{"access_token":"t"}');
    await client(http).token();
    expect(sent[0]?.headers).toEqual({ "Content-Type": "application/x-www-form-urlencoded" });
    const assertion = new URLSearchParams(sent[0]?.body).get("assertion") ?? "";
    expect(claims(assertion)).toEqual({
      iss: KEY.client_email,
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: KEY.token_uri,
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
  });

  it("reads with the token it was given", async () => {
    const { sent, http } = store();
    await client(http).get("/edits/e/tracks", "the-token");
    expect(sent[0]?.headers).toEqual({ Authorization: "Bearer the-token" });
  });
});

describe("looking an app up by its bundle id", () => {
  it("names the app when Apple's answer for it has no id", async () => {
    const found = { data: [{ attributes: { bundleId: "dev.example.App" } }] };
    await expect(iosAppId({ get: async () => found }, { bundleId: "dev.example.App" })).rejects.toThrow("the app dev.example.App App Store Connect answered with has no id");
  });
});

describe("the vault CLI's answers", () => {
  const cli = (result: Partial<CommandResult>) => {
    const ran: CommandOptions[] = [];
    const exec = async (_argv: readonly string[], options: CommandOptions): Promise<CommandResult> => {
      ran.push(options);
      return { code: 1, stdout: "", stderr: "", timedOut: false, ...result };
    };
    return { ran, exec };
  };

  it("is the installed `secrets`, given 10 s to read and two minutes for a finger on the sensor", async () => {
    expect(SECRETS_BIN).toBe(join(homedir(), ".local", "bin", "secrets"));
    const { ran, exec } = cli({ code: 0 });
    await vaultSecrets(exec).get("X");
    await vaultSecrets(exec).unlock();
    expect(ran).toEqual([{ timeoutMs: 10_000 }, { timeoutMs: 120_000 }]);
  });

  it("says which key is locked away", async () => {
    await expect(vaultSecrets(cli({ stderr: "the vault is locked" }).exec).get("APP_STORE_KEY_ID")).rejects.toThrow("APP_STORE_KEY_ID: the Touch ID vault is locked for this process");
  });

  it.each([
    [{ stderr: " keychain error \n" }, "could not read X from the vault: keychain error"],
    [{ code: 7, stderr: " \n" }, "could not read X from the vault: exit 7"],
  ])("says why a read failed", async (result, message) => {
    await expect(vaultSecrets(cli(result).exec).get("X")).rejects.toThrow(new Error(message));
  });

  it.each([
    [{ stderr: " cancelled \n" }, "cancelled"],
    [{ code: null, timedOut: true }, "Touch ID prompt timed out"],
    [{ code: 2 }, "exit 2"],
  ])("says why an unlock failed", async (result, message) => {
    await expect(vaultSecrets(cli(result).exec).unlock()).rejects.toThrow(new Error(message));
  });

  it.each([
    ["the binary is gone", true, "could not identify caller process", BINARY_REPLACED_MESSAGE],
    ["the binary is there", false, "could not identify caller process", "could not identify caller process"],
    ["the failure is another", true, "cancelled", "cancelled"],
  ])("blames a replaced node binary only when %s", async (_, gone, stderr, message) => {
    await expect(secretsOf(cli({ stderr }).exec, "movies", "/bin/secrets", () => gone).unlock()).rejects.toThrow(new Error(message));
    expect(BINARY_REPLACED_MESSAGE).toMatch(/node binary was replaced: it is restarting/);
  });

  it("finds this process's own node binary in place", async () => {
    await expect(vaultSecrets(cli({ stderr: "could not identify caller process" }).exec).unlock()).rejects.toThrow(new Error("could not identify caller process"));
  });
});

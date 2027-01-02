import { generateKeyPairSync } from "node:crypto";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SECRETS_BIN } from "../../src/app-stores/vault.js";
import type { CommandOptions, CommandResult } from "../../src/host/exec.js";
import { liveDeps } from "../../src/mobile-release/live-deps.js";
import { KINOWO } from "../kinowo.js";

// The wiring of a real run, with the two things it reaches the machine through replaced: commands
// (git, the vault) are answered here, and so is the network.
const commands = vi.hoisted(() => ({
  ran: [] as { argv: readonly string[]; options: CommandOptions }[],
  answer: (_argv: readonly string[]): CommandResult => ({ code: 0, stdout: "", stderr: "", timedOut: false }),
}));
vi.mock("../../src/host/exec.js", async (original) => ({
  ...(await original<typeof import("../../src/host/exec.js")>()),
  createCommandRunner: () => ({
    run: async (argv: readonly string[], options: CommandOptions) => {
      commands.ran.push({ argv, options });
      return commands.answer(argv);
    },
    killRunning: () => 0,
  }),
}));

const said = (stdout: string, code = 0, stderr = ""): CommandResult => ({ code, stdout, stderr, timedOut: false });
const PEM = generateKeyPairSync("ec", { namedCurve: "P-256", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey;
const PLAY_KEY = JSON.stringify({
  client_email: "lane@example.test",
  private_key: generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey,
  token_uri: "https://oauth.example.test/token",
});
const VAULT: Readonly<Record<string, string>> = { APP_STORE_KEY_ID: "KEY", APP_STORE_ISSUER_ID: "issuer", APP_STORE_KEY_P8: PEM, PLAY_SERVICE_ACCOUNT_JSON: PLAY_KEY };

let requests: { url: string; method: string }[];
beforeEach(() => {
  commands.ran.length = 0;
  // A linked worktree answers with the main checkout's .git.
  commands.answer = (argv) => (argv[0] === "git" ? said("/checkouts/main/.git\n") : said(`${VAULT[argv[3] ?? ""] ?? ""}\n`));
  requests = [];
  // Only the names a `secrets run` would have set count, so none of this machine's own leak in.
  for (const name of Object.values(KINOWO.vault.names)) vi.stubEnv(name, "");
  vi.stubGlobal("fetch", async (url: string, init: { method: string }) => {
    requests.push({ url, method: init.method });
    return url.startsWith("https://oauth.") ? new Response('{"access_token":"t"}') : new Response('{"data":[]}', { status: url.endsWith("/missing") ? 404 : 200 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a release run's real dependencies", () => {
  it("releases from the main checkout even when the config names a worktree", async () => {
    const deps = await liveDeps({ ...KINOWO, repoDir: "/checkouts/worktree" });
    expect(deps.repoDir).toBe("/checkouts/main");
    expect(deps.workDir).toBe(tmpdir());
    expect(deps.processes.pid).toBe(process.pid);
    expect(commands.ran).toEqual([{ argv: ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], options: { timeoutMs: 10_000, cwd: "/checkouts/worktree" } }]);
  });

  it("stops, saying what git said, when the configured directory is no checkout", async () => {
    commands.answer = () => said("", 128, "fatal: not a git repository");
    await expect(liveDeps(KINOWO)).rejects.toThrow("git exited 128: fatal: not a git repository");
  });

  it("takes a key `secrets run` put in the environment, and asks the product's vault namespace for the rest", async () => {
    vi.stubEnv("APP_STORE_KEY_ID", "from-environment");
    const { secrets } = await liveDeps(KINOWO);
    expect(await secrets("APP_STORE_KEY_ID")).toBe("from-environment");
    expect(await secrets("APP_STORE_ISSUER_ID")).toBe("issuer");
    expect(commands.ran.slice(1).map((ran) => ran.argv)).toEqual([[SECRETS_BIN, "get", "movies", "APP_STORE_ISSUER_ID"]]);
  });

  it("talks to both stores as this product, and fails on a refused answer", async () => {
    const { asc, play } = await liveDeps(KINOWO);
    await asc.get("/v1/apps");
    await play.get("/edits", await play.token());
    expect(requests.map((request) => request.url)).toEqual([
      "https://api.appstoreconnect.apple.com/v1/apps",
      "https://oauth.example.test/token",
      "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/net.pawel.kinowo/edits",
    ]);
    await expect(asc.get("/v1/missing")).rejects.toThrow(/^HTTP 404/);
  });

  it("stamps each log line with the local time, and counts the clock in whole seconds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 0, 2, 9, 5, 7, 900));
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void out.push(line));
    const deps = await liveDeps(KINOWO);
    deps.log("uploading");
    expect(out).toEqual(["09:05:07 uploading"]);
    expect(deps.nowSeconds()).toBe(Math.floor(new Date(2027, 0, 2, 9, 5, 7).getTime() / 1000));
  });

  it("sleeps for as long as it is asked to", async () => {
    vi.useFakeTimers();
    const { sleep } = await liveDeps(KINOWO);
    let woke = false;
    const slept = sleep(30_000).then(() => (woke = true));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(woke).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await slept;
    expect(woke).toBe(true);
  });
});

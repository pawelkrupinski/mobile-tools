import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SECRETS_BIN } from "../../src/app-stores/vault.js";
import type { CommandResult } from "../../src/host/exec.js";
import { androidSigned } from "../../src/mobile-release/android-signed.js";
import { KINOWO } from "../kinowo.js";
import { signingFilesIn, VAULT } from "./fakes.js";

// The vault CLI and the command run on the terminal are replaced; the key files are real ones in a temp dir.
const machine = vi.hoisted(() => ({
  vault: [] as (readonly string[])[],
  ran: [] as { argv: readonly string[]; keys: Record<string, string>; keyDir: string }[],
  unlocked: false,
  exit: 0,
  signing: (_env: Readonly<Record<string, string>>): Record<string, string> => ({}),
  answer: (_argv: readonly string[]): CommandResult => ({ code: 0, stdout: "", stderr: "", timedOut: false }),
}));
vi.mock("../../src/host/exec.js", async (original) => ({
  ...(await original<typeof import("../../src/host/exec.js")>()),
  createCommandRunner: () => ({
    run: async (argv: readonly string[]) => {
      machine.vault.push(argv);
      return machine.answer(argv);
    },
    killRunning: () => 0,
  }),
  runOnTerminal: async (argv: readonly string[], env: Readonly<Record<string, string>>) => {
    machine.ran.push({ argv, keys: machine.signing(env), keyDir: dirname(env["KINOWO_RELEASE_STORE_FILE"] ?? "") });
    return machine.exit;
  },
}));

const said = (code: number, stdout = "", stderr = ""): CommandResult => ({ code, stdout, stderr, timedOut: false });
const SIGNALS = ["SIGINT", "SIGTERM"] as const;

let errors: string[];
let before: Record<string, Function[]>;
beforeEach(() => {
  machine.vault.length = 0;
  machine.ran.length = 0;
  machine.unlocked = false;
  machine.exit = 0;
  machine.signing = signingFilesIn;
  // A vault that is locked until it is unlocked.
  machine.answer = (argv) => {
    if (argv[1] === "unlock") {
      machine.unlocked = true;
      return said(0);
    }
    return machine.unlocked ? said(0, VAULT[argv[3] ?? ""]) : said(1, "", "the vault is locked");
  };
  errors = [];
  vi.spyOn(console, "error").mockImplementation((line: string) => void errors.push(line));
  before = Object.fromEntries(SIGNALS.map((signal) => [signal, process.listeners(signal)]));
});
afterEach(() => {
  for (const signal of SIGNALS) for (const listener of process.listeners(signal)) if (!before[signal]?.includes(listener)) process.off(signal, listener);
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

describe("scripts/android-signed", () => {
  it.each([
    ["as typed", ["./gradlew", "runOnDevice"]],
    ["after --", ["--", "./gradlew", "runOnDevice"]],
  ])("unlocks the vault once, runs the command %s with the signing keys and takes its exit code", async (_, given) => {
    machine.exit = 3;
    await androidSigned(KINOWO, given);
    expect(process.exitCode).toBe(3);
    expect(machine.ran).toHaveLength(1);
    const [ran] = machine.ran;
    expect(ran?.argv).toEqual(["./gradlew", "runOnDevice"]);
    expect(ran?.keys["KINOWO_RELEASE_STORE_FILE"]).toBe("JKS-BYTES mode=600");
    // In a fresh directory of the system's temp dir, gone once the command ends.
    expect(dirname(resolve(ran?.keyDir ?? ""))).toBe(resolve(tmpdir()));
    expect(readdirSync(tmpdir())).not.toContain(ran?.keyDir.slice(ran.keyDir.lastIndexOf("/") + 1));
    expect(machine.vault.filter((argv) => argv[1] === "unlock")).toEqual([[SECRETS_BIN, "unlock", "movies"]]);
  });

  it("stays alive through Ctrl-C and a kill, so that it is still there to remove the keys", async () => {
    await androidSigned(KINOWO, ["true"]);
    for (const signal of SIGNALS) expect(process.listenerCount(signal)).toBe((before[signal]?.length ?? 0) + 1);
  });

  it("says why and fails when it cannot sign, running nothing", async () => {
    machine.answer = () => said(1, "", "secret not found");
    await androidSigned(KINOWO, ["./gradlew"]);
    expect(process.exitCode).toBe(1);
    expect(errors).toEqual([expect.stringMatching(/^✗ could not read KINOWO_RELEASE_KEYSTORE_BASE64 from the vault: secret not found$/)]);
    expect(machine.ran).toEqual([]);
  });
});

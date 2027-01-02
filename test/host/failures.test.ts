import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCommandRunner } from "../../src/host/exec.js";
import { nodeFiles, nodeRunFiles, readTextFilesEnding } from "../../src/host/files.js";

let dir: string;
let warnings: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "host-failures-"));
  warnings = [];
  vi.spyOn(console, "warn").mockImplementation((line: string) => void warnings.push(line));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("nodeFiles.remove", () => {
  it("is no failure for a file already gone", async () => {
    await expect(nodeFiles.remove(join(dir, "gone"))).resolves.toBeUndefined();
  });

  it("rejects when the path is there and stays there", async () => {
    mkdirSync(join(dir, "folder"));
    await expect(nodeFiles.remove(join(dir, "folder"))).rejects.toThrow("folder");
    expect(existsSync(join(dir, "folder"))).toBe(true);
  });
});

describe("nodeRunFiles.readTextOrNull", () => {
  it("is quietly null for a file not written yet", () => {
    expect(nodeRunFiles.readTextOrNull(join(dir, "exit"))).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("says so when a file is there and cannot be read", () => {
    expect(nodeRunFiles.readTextOrNull(dir)).toBeNull();
    expect(warnings).toEqual([expect.stringContaining(`could not read ${dir}: EISDIR`)]);
  });
});

describe("readTextFilesEnding", () => {
  it("reads every file with the suffix, by name, and no other", async () => {
    writeFileSync(join(dir, "pl.txt"), "Nowe kina.\n");
    writeFileSync(join(dir, "en.txt"), "New cinemas.");
    writeFileSync(join(dir, "readme.md"), "no");
    expect([...(await readTextFilesEnding(dir, ".txt"))].sort(([a], [b]) => a.localeCompare(b))).toEqual([["en.txt", "New cinemas."], ["pl.txt", "Nowe kina.\n"]]);
  });
});

/** Kills of process groups fail with `code`; everything else is the real `process.kill`. */
function refusingGroupKills(code: string) {
  const real = process.kill.bind(process);
  return vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid < 0) {
      real(pid, signal); // the group really ends, so the test leaves nothing running
      throw Object.assign(new Error(`kill ${code}`), { code });
    }
    return real(pid, signal);
  });
}

describe("killing what is still running", () => {
  const killedWith = async (code: string) => {
    const commands = createCommandRunner();
    const run = commands.run(["sleep", "30"], { timeoutMs: 60_000 });
    const spy = refusingGroupKills(code);
    const killed = commands.killRunning();
    spy.mockRestore();
    await run;
    return killed;
  };

  it("is quiet about a group already gone", async () => {
    expect(await killedWith("ESRCH")).toBe(0);
    expect(warnings).toEqual([]);
  });

  it("says so when a group could not be killed", async () => {
    expect(await killedWith("EPERM")).toBe(0);
    expect(warnings).toEqual([expect.stringContaining("kill EPERM")]);
  });

  it("falls back to the child on a timeout, saying why the group could not be killed", async () => {
    const spy = refusingGroupKills("EPERM");
    const result = await createCommandRunner().run(["sleep", "30"], { timeoutMs: 100 });
    spy.mockRestore();
    expect(result.timedOut).toBe(true);
    expect(warnings).toEqual([expect.stringContaining("kill EPERM")]);
  });
});

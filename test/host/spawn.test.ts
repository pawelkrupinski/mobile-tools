import { ChildProcess } from "node:child_process";
import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runOnTerminal, spawnDetached } from "../../src/host/exec.js";
import { describeFailure, errorCode, messageOf } from "../../src/host/failures.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "spawn-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("spawnDetached", () => {
  it("runs the command in a session of its own, in cwd, with the added env, both streams on the descriptor", async () => {
    const log = join(dir, "log");
    const out = openSync(log, "a");
    const pid = spawnDetached(["sh", "-c", 'echo "$ADDED $PWD"; echo bad >&2; test "$(ps -o pgid= -p $$ | tr -d " ")" = "$$" && echo leader'], { cwd: dir, env: { ADDED: "yes" }, out });
    closeSync(out);
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(readFileSync(log, "utf8")).toMatch(/^yes \S*spawn-\S*\nbad\nleader\n$/));
  });

  it("does not hold this process open for it", () => {
    const unref = vi.spyOn(ChildProcess.prototype, "unref");
    spawnDetached(["true"], { cwd: dir, env: {}, out: 1 });
    expect(unref).toHaveBeenCalledTimes(1);
    unref.mockRestore();
  });

  it("refuses an empty command", () => {
    expect(() => spawnDetached([], { cwd: dir, env: {}, out: 1 })).toThrow("empty command");
  });

  it("throws when the command cannot be started, saying why when the system says, without ending this process", async () => {
    const warnings: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((line: string) => void warnings.push(line));
    const missing = join(dir, "missing");
    expect(() => spawnDetached([missing], { cwd: dir, env: {}, out: 1 })).toThrow(`could not start ${missing}`);
    await vi.waitFor(() => expect(warnings).toEqual([expect.stringContaining(`could not start ${missing}: spawn`)]));
    spy.mockRestore();
  });
});

describe("runOnTerminal", () => {
  it("answers with the command's exit code, run with the added env", async () => {
    expect(await runOnTerminal(["sh", "-c", 'exit "$CODE"'], { CODE: "3" })).toBe(3);
  });

  it("gives the command this process's own terminal, not pipes", async () => {
    const own = fstatSync(1);
    const same = 'const s = require("node:fs").fstatSync(1); process.exit(`${s.dev}:${s.ino}` === process.env.OWN ? 0 : 1)';
    expect(await runOnTerminal([process.execPath, "-e", same], { OWN: `${own.dev}:${own.ino}` })).toBe(0);
  });

  it("answers 128 for a command a signal ended", async () => {
    expect(await runOnTerminal(["sh", "-c", "kill -KILL $$"], {})).toBe(128);
  });

  it("rejects an empty command and one that cannot be started", async () => {
    await expect(runOnTerminal([], {})).rejects.toThrow("empty command");
    await expect(runOnTerminal([join(dir, "missing")], {})).rejects.toThrow("ENOENT");
  });
});

describe("reading a thrown value", () => {
  it("says what it says", () => {
    expect([messageOf(new Error("boom")), messageOf("plain")]).toEqual(["boom", "plain"]);
  });

  it("finds its code only where there is a textual one", () => {
    expect(errorCode({ code: "ENOENT" })).toBe("ENOENT");
    for (const value of [null, undefined, "ENOENT", {}, { code: 2 }]) expect(errorCode(value)).toBe("");
  });

  it("reports a failed command by how it ended and its last three lines", () => {
    const ended = { code: 2, stdout: "", stderr: "", timedOut: false };
    expect(describeFailure(["git"], { ...ended, timedOut: true })).toBe("git timed out");
    expect(describeFailure(["git"], ended)).toBe("git exited 2");
    expect(describeFailure(["git"], { ...ended, code: null, stdout: "a\nb\nc\nd\n" })).toBe("git exited abnormally: b c d");
    expect(describeFailure(["git"], { ...ended, stdout: "out", stderr: "err\n" })).toBe("git exited 2: err");
  });
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCommandRunner, keepTail, processAlive, restartSelf } from "../../src/host/exec.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "exec-"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const run = (script: string, options: Partial<Parameters<ReturnType<typeof createCommandRunner>["run"]>[1]> = {}) =>
  createCommandRunner().run(["sh", "-c", script], { timeoutMs: 10_000, ...options });

describe("what a command leaves", () => {
  it("is its exit code and each stream apart, with nothing else", async () => {
    expect(await run("printf out; printf err >&2; exit 3")).toEqual({ code: 3, stdout: "out", stderr: "err", timedOut: false });
    expect(await run("true", { stderr: "apart" })).toEqual({ code: 0, stdout: "", stderr: "", timedOut: false });
  });

  it("has stderr in stdout when they are merged", async () => {
    const result = await run("echo one; echo two >&2", { stderr: "merged" });
    expect(result.stderr).toBe("");
    expect(result.stdout.trim().split("\n").sort()).toEqual(["one", "two"]);
  });

  it("is a failure, not a throw, when there is no command", async () => {
    expect(await createCommandRunner().run([], { timeoutMs: 10 })).toEqual({ code: null, stdout: "", stderr: "empty command", timedOut: false });
  });

  it("is a failure saying why when the command cannot be started, with no timer left behind", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const missing = join(dir, "missing");
    expect(await createCommandRunner().run([missing], { timeoutMs: 10_000 })).toEqual({ code: null, stdout: "", stderr: `spawn ${missing} ENOENT`, timedOut: false });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("what a command is given", () => {
  it("reads the input on its stdin, and an empty stdin without one", async () => {
    expect((await run("cat", { input: "typed\n" })).stdout).toBe("typed\n");
    expect((await run("cat")).stdout).toBe("");
  });

  it("may exit without reading its input", async () => {
    expect(await run("exit 0", { input: "x".repeat(4_000_000) })).toMatchObject({ code: 0, timedOut: false });
  });

  it("has the added env beside this process's own", async () => {
    expect((await run('echo "$ADDED"; test -n "$PATH" && echo path; test -n "$HOME" && echo home', { env: { ADDED: "yes" } })).stdout).toBe("yes\npath\nhome\n");
  });
});

describe("a streamed command's lines", () => {
  it("are cut per stream, the unterminated rest flushed at close", async () => {
    // The command goes on only once the stderr line has arrived, so the order is the lines' own and not the two pipes'.
    const go = join(dir, "go");
    const lines: string[] = [];
    const result = await run(`printf a; echo x >&2; while [ ! -e '${go}' ]; do sleep 0.01; done; printf 'b\\nc'; printf d >&2`, {
      onLine: (line) => {
        lines.push(line);
        if (line === "x") writeFileSync(go, "");
      },
    });
    expect(lines).toEqual(["x", "ab", "c", "d"]);
    expect(result).toMatchObject({ stdout: "ab\nc", stderr: "x\nd" });
  });

  it("keep a character split between two chunks whole, and show one cut off by the end", async () => {
    const go = join(dir, "go");
    const lines: string[] = [];
    // "é" is C3 A9: its first byte, then (once the stderr line is through) its second, then a lead byte with nothing after it.
    const script = `printf 'one\\n\\303'; sleep 0.2; echo x >&2; while [ ! -e '${go}' ]; do sleep 0.01; done; printf '\\251\\n\\303'`;
    const result = await run(script, {
      onLine: (line) => {
        lines.push(line);
        if (line === "x") writeFileSync(go, "");
      },
    });
    expect(result.stdout).toBe("one\né\n�");
    expect(lines).toContain("é");
  });

  it("do not end with an empty one", async () => {
    const lines: string[] = [];
    await run("echo whole", { onLine: (line) => lines.push(line) });
    expect(lines).toEqual(["whole"]);
  });
});

describe("keepTail", () => {
  it("cuts nothing at exactly the cap", () => {
    expect(keepTail("ab", "c", 3)).toBe("abc");
  });

  it("reads a marker only at the start, so one the command printed itself is output like any other", () => {
    expect(keepTail("", "ab[… 7 characters truncated …]\ncd", 4)).toBe("[… 29 characters truncated …]\n]\ncd");
  });
});

describe("ending commands", () => {
  it("kills one that ignores SIGTERM", async () => {
    expect(await run("trap '' TERM; sleep 2", { timeoutMs: 100 })).toMatchObject({ code: null, timedOut: true });
  });

  it("signals nothing once a command has ended, and leaves no timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const commands = createCommandRunner();
    await commands.run(["true"], { timeoutMs: 10_000 });
    expect(vi.getTimerCount()).toBe(0);
    const kill = vi.spyOn(process, "kill");
    expect(commands.killRunning()).toBe(0);
    expect(kill).not.toHaveBeenCalled();
  });

  it("signals nothing for a command that never started", async () => {
    const commands = createCommandRunner();
    const ended = commands.run([join(dir, "missing")], { timeoutMs: 10_000 });
    const kill = vi.spyOn(process, "kill");
    expect(commands.killRunning()).toBe(0);
    expect(kill).not.toHaveBeenCalled();
    await ended;
  });

  it("signals a command once, however often the runner is told to end them", async () => {
    const commands = createCommandRunner();
    const ended = commands.run(["sleep", "5"], { timeoutMs: 10_000 });
    const kill = vi.spyOn(process, "kill");
    expect([commands.killRunning(), commands.killRunning()]).toEqual([1, 0]);
    expect(kill).toHaveBeenCalledTimes(1);
    await ended;
  });
});

describe("this process and others", () => {
  it("knows which are running, counting one it may not signal", async () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(1)).toBe(true);
    const ended = Number((await run("echo $$")).stdout);
    expect(processAlive(ended)).toBe(false);
  });

  it("is restarted by a SIGTERM to itself", () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    restartSelf();
    expect(kill.mock.calls).toEqual([[process.pid, "SIGTERM"]]);
  });
});

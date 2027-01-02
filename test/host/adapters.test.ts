import { fstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError, mayHaveApplied } from "../../src/host/failures.js";
import { nodeFiles, nodeRunFiles } from "../../src/host/files.js";
import { checkedHttp, fetchClient } from "../../src/host/http.js";
import { systemEvery } from "../../src/host/system.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "adapters-"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("what a refused request says", () => {
  it("quotes the start of what the server said, trimmed, and nothing when it said nothing", () => {
    expect(new HttpError("https://x", 500, "\n  down for maintenance \n").message).toBe("HTTP 500 from https://x: down for maintenance");
    expect(new HttpError("https://x", 500, ` ${"y".repeat(400)}`).message).toBe(`HTTP 500 from https://x: ${"y".repeat(300)}`);
    expect(new HttpError("https://x", 500, " \n").message).toBe("HTTP 500 from https://x");
  });

  it("means a write may have gone through from 500 up, never below", () => {
    expect([499, 500].map((status) => mayHaveApplied(new HttpError("https://x", status, "")))).toEqual([false, true]);
  });
});

describe("the real HTTP client", () => {
  it("sends the method, headers and body it is given, a GET when no method is, and gives the answer whole", async () => {
    const sent = vi.fn<typeof fetch>(async () => new Response("hello", { status: 201, headers: { "x-a": "1" } }));
    vi.stubGlobal("fetch", sent);
    const answer = await fetchClient("https://x/", { method: "PUT", headers: { a: "b" }, body: "{}", timeoutMs: 5_000 });
    await fetchClient("https://x/", { timeoutMs: 5_000 });
    expect(sent.mock.calls.map(([, init]) => [init?.method, init?.headers, init?.body, init?.signal instanceof AbortSignal])).toEqual([
      ["PUT", { a: "b" }, "{}", true],
      ["GET", undefined, undefined, true],
    ]);
    expect([answer.status, answer.body, answer.headers.get("x-a")]).toEqual([201, "hello", "1"]);
  });

  const answeredWith = (status: number) => checkedHttp(async () => ({ status, headers: new Headers(), body: "" }))("https://x/", { timeoutMs: 1 });

  it.each([200, 299])("takes %i as an answer", async (status) => {
    await expect(answeredWith(status)).resolves.toMatchObject({ status });
  });

  it.each([199, 300])("takes %i as a failure", async (status) => {
    await expect(answeredWith(status)).rejects.toBeInstanceOf(HttpError);
  });
});

describe("the repeating check", () => {
  it("runs at its interval until it is stopped", async () => {
    vi.useFakeTimers();
    const check = vi.fn<() => void>();
    const stop = systemEvery(1_000, check);
    await vi.advanceTimersByTimeAsync(2_000);
    stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("does not keep the process alive", () => {
    const unref = vi.fn<() => void>();
    vi.stubGlobal("setInterval", () => ({ unref }));
    systemEvery(1_000, () => {});
    expect(unref).toHaveBeenCalled();
  });
});

describe("the release's files", () => {
  it("fails, rather than reading as taken, when a lock cannot be written, and says nothing about a draft never made", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(nodeFiles.createExclusive(join(dir, "missing", "lock"), "1")).rejects.toThrow("ENOENT");
    expect(warn).not.toHaveBeenCalled();
  });

  it("creates a lock once, leaving no draft beside it", async () => {
    const lock = join(dir, "lock");
    expect([await nodeFiles.createExclusive(lock, "1"), await nodeFiles.createExclusive(lock, "2")]).toEqual([true, false]);
    expect([readFileSync(lock, "utf8"), readdirSync(dir)]).toEqual(["1", ["lock"]]);
  });

  it("closes the log a run appended to", () => {
    const handle = nodeRunFiles.openAppend(join(dir, "log"));
    nodeRunFiles.closeAppend(handle);
    expect(() => fstatSync(handle)).toThrow("EBADF");
  });

  it("removes a tree that is not there without complaint", async () => {
    await expect(nodeFiles.removeTree(join(dir, "gone"))).resolves.toBeUndefined();
    expect(() => nodeRunFiles.removeTree(join(dir, "gone"))).not.toThrow();
  });
});

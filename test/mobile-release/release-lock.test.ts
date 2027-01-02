// The release lock between two runs, over real files in a temporary directory.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nodeFiles, type WorkFiles } from "../../src/host/files.js";
import { lockVersion, type LockDeps } from "../../src/mobile-release/release.js";

/** Run after each step that can put a file on disk, as a second process would be scheduled between two of them. */
const between = vi.hoisted(() => ({ step: async (): Promise<void> => {} }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const then = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    const result = await call(...args);
    await between.step();
    return result;
  };
  return { ...real, open: then(real.open), writeFile: then(real.writeFile), link: then(real.link) };
});

const FIRST = 101;
const SECOND = 202;
const DEAD = 999;
let dir: string;
let lock: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "release-lock-"));
  lock = join(dir, "kinowo-mobile-release-2.0.10.lock");
});
afterEach(() => {
  between.step = async () => {};
  rmSync(dir, { recursive: true, force: true });
});

const run = (pid: number, files: WorkFiles = nodeFiles): LockDeps => ({
  project: { slug: "kinowo" } as LockDeps["project"],
  workDir: dir,
  files,
  processes: { pid, alive: (holder) => holder === FIRST || holder === SECOND },
});

describe("two runs taking the release lock", () => {
  it("never shows the second a lock without its holder", async () => {
    const seen: string[] = [];
    between.step = async () => {
      const text = await nodeFiles.readText(lock).catch(() => null);
      if (text !== null) seen.push(text);
    };
    await lockVersion(run(FIRST), "2.0.10");
    expect(seen).not.toEqual([]);
    expect(new Set(seen)).toEqual(new Set([String(FIRST)]));
    expect(readdirSync(dir)).toEqual(["kinowo-mobile-release-2.0.10.lock"]);
  });

  it("leaves the lock of the run that took a dead one over first", async () => {
    writeFileSync(lock, String(DEAD));
    let overtaken = false;
    // The second run reads the dead holder, and before it acts on that the first takes the lock over.
    const slow: WorkFiles = {
      ...nodeFiles,
      readText: async (path) => {
        const text = await nodeFiles.readText(path);
        if (!overtaken) {
          overtaken = true;
          await lockVersion(run(FIRST), "2.0.10");
        }
        return text;
      },
    };
    await expect(lockVersion(run(SECOND, slow), "2.0.10")).rejects.toThrow(`already running (pid ${FIRST})`);
    expect(readFileSync(lock, "utf8")).toBe(String(FIRST));
    expect(readdirSync(dir)).toEqual(["kinowo-mobile-release-2.0.10.lock"]);
  });

  it("lets only one of them remove a dead lock at a time", async () => {
    writeFileSync(lock, String(DEAD));
    let second: unknown = null;
    const midTakeover: WorkFiles = {
      ...nodeFiles,
      remove: async (path) => {
        if (path === lock) second = await lockVersion(run(SECOND), "2.0.10").catch((error: unknown) => error);
        await nodeFiles.remove(path);
      },
    };
    await lockVersion(run(FIRST, midTakeover), "2.0.10");
    expect(String(second)).toContain("is taking over the release lock");
    expect(readFileSync(lock, "utf8")).toBe(String(FIRST));
  });

  it("leaves a takeover file a dead run left, naming it to be removed by hand", async () => {
    writeFileSync(lock, String(DEAD));
    writeFileSync(`${lock}.takeover`, String(DEAD));
    await expect(lockVersion(run(FIRST), "2.0.10")).rejects.toThrow(`remove ${lock}.takeover`);
    expect(readFileSync(lock, "utf8")).toBe(String(DEAD));
  });
});

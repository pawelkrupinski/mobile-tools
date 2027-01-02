import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveDeps } from "../../src/mobile-release/live-deps.js";
import { mobileShip, usage } from "../../src/mobile-release/main.js";
import { release, type ReleaseDeps, type ReleaseOptions } from "../../src/mobile-release/release.js";
import { KINOWO } from "../kinowo.js";

// Both are replaced: nothing here reaches a store, the vault or a process.
vi.mock("../../src/mobile-release/live-deps.js", () => ({ liveDeps: vi.fn<typeof liveDeps>() }));
vi.mock("../../src/mobile-release/release.js", () => ({ release: vi.fn<typeof release>() }));

class Exit extends Error {
  constructor(readonly code: unknown) {
    super(`exit ${String(code)}`);
  }
}

let out: string[];
beforeEach(() => {
  out = [];
  vi.mocked(release).mockReset();
  vi.mocked(liveDeps).mockReset().mockResolvedValue({} as ReleaseDeps);
  vi.spyOn(console, "log").mockImplementation((line: string) => void out.push(line));
  vi.spyOn(console, "error").mockImplementation((line: string) => void out.push(line));
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Exit(code);
  });
});
afterEach(() => vi.restoreAllMocks());

const asked = (): ReleaseOptions => {
  const [call] = vi.mocked(release).mock.calls;
  if (!call) throw new Error("release was not called");
  return call[1];
};

describe("scripts/mobile-ship.sh", () => {
  it("answers --help with the usage and exit 0, before anything is read", async () => {
    await expect(mobileShip(KINOWO, ["--help"])).rejects.toMatchObject({ code: 0 });
    expect(out).toEqual([usage(["pl", "en"], "")]);
    expect(liveDeps).not.toHaveBeenCalled();
  });

  it("refuses an --only that names no store with exit 2", async () => {
    await expect(mobileShip(KINOWO, ["--only", "web"])).rejects.toMatchObject({ code: 2 });
    expect(out).toEqual(["✗ --only takes ios or android, not web"]);
    expect(liveDeps).not.toHaveBeenCalled();
  });

  it("releases both stores for real with the generic notes when given no options", async () => {
    await mobileShip(KINOWO, []);
    expect(asked()).toEqual({ dryRun: false, force: false, notes: expect.any(Function), overwriteNotes: false });
    expect(asked().notes("pl")).toBe(KINOWO.genericNotes["pl"]);
  });

  it("passes every option on", async () => {
    await mobileShip(KINOWO, ["--dry-run", "--force", "--version", "3.1.0", "--only", "ios"]);
    expect(asked()).toMatchObject({ dryRun: true, force: true, requested: "3.1.0", only: "ios", overwriteNotes: false });
  });

  it("ships the notes of --notes-dir over what the stores hold", async () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-"));
    writeFileSync(join(dir, "pl.txt"), "Nowe kina.\n");
    await mobileShip(KINOWO, ["--notes-dir", dir]);
    rmSync(dir, { recursive: true, force: true });
    expect(asked().overwriteNotes).toBe(true);
    expect(asked().notes("pl-PL")).toBe("Nowe kina.");
  });

  it("names the script, every option and the product's note files in its usage", () => {
    const text = usage(["pl", "en"], "mobile/");
    for (const said of ["mobile/scripts/mobile-ship.sh", "--dry-run", "--version X.Y.Z", "--force", "--only ios|android", "--notes-dir DIR", "pl.txt, en.txt"]) {
      expect(text).toContain(said);
    }
  });

  it("refuses an unknown option", async () => {
    await expect(mobileShip(KINOWO, ["--publish"])).rejects.toThrow("--publish");
    expect(release).not.toHaveBeenCalled();
  });

  it("exits 1 with the failure's message when the release fails", async () => {
    vi.mocked(release).mockRejectedValue(new Error("build failed"));
    await expect(mobileShip(KINOWO, [])).rejects.toMatchObject({ code: 1 });
    expect(out).toEqual(["✗ build failed"]);
  });
});

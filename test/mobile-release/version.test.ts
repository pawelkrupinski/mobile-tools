import { describe, expect, it } from "vitest";
import { compareVersions, decideVersion, isVersion, nextPatch } from "../../src/mobile-release/version.js";

describe("version order", () => {
  it("compares numerically, missing components as 0", () => {
    expect(compareVersions("2.0.10", "2.0.9")).toBeGreaterThan(0);
    expect(compareVersions("2.0", "2.0.0")).toBe(0);
    expect(compareVersions("1.9.9", "2.0")).toBeLessThan(0);
  });

  it("bumps the patch, padding a short version", () => {
    expect(nextPatch("2.0.9")).toBe("2.0.10");
    expect(nextPatch("2.1")).toBe("2.1.1");
  });
});

describe("what counts as a version", () => {
  it.each(["2", "2.1", "2.0.10", "10.0.1"])("accepts %s", (value) => expect(isVersion(value)).toBe(true));
  it.each(["2.0.9 (hotfix)", "build 2.0.9", "2.0.9.1", "Initial", ""])("refuses '%s'", (value) => expect(isVersion(value)).toBe(false));
});

describe("decideVersion", () => {
  it("keeps a version main raised past the next patch, and says why", () => {
    expect(decideVersion({ onMain: "2.1.0", released: ["2.0.9"] }))
      .toEqual({ version: "2.1.0", bump: false, reason: "main's 2.1.0 is newer than anything either store released" });
  });

  it("ships main's version when neither store has released anything, requested or not", () => {
    expect(decideVersion({ onMain: "2.0.0", released: [] })).toMatchObject({ version: "2.0.0", bump: false });
    expect(decideVersion({ onMain: "2.0.0", released: [] }, "2.0.1")).toEqual({ version: "2.0.1", bump: true, reason: "requested" });
  });

  it.each([
    ["behind a release", "2.0.8", "2.0.9", "2.0.10"],
    ["a released number written shorter", "2.0", "2.0.0", "2.0.1"],
  ])("moves past main's version when it is %s", (_, onMain, released, next) => {
    expect(decideVersion({ onMain, released: [released] })).toMatchObject({ version: next, bump: true });
  });

  it("is not steered by a store release name that is no version", () => {
    expect(decideVersion({ onMain: "2.0.9", released: ["2.0.9", "3.0-rc1"] })).toMatchObject({ version: "2.0.10" });
  });

  it("accepts main's own version when requested, and refuses the released number written differently", () => {
    expect(decideVersion({ onMain: "2.0.10", released: ["2.0.9"] }, "2.0.10")).toMatchObject({ version: "2.0.10", bump: false });
    expect(() => decideVersion({ onMain: "2.0", released: ["2.0.0"] }, "2.0")).toThrow(/not newer than the released 2\.0\.0/);
  });

  it("ships main's version when it is newer than everything either store released", () => {
    expect(decideVersion({ onMain: "2.0.10", released: ["2.0.9", "2.0.9"] })).toMatchObject({ version: "2.0.10", bump: false });
  });

  it("bumps to the smallest version above BOTH stores' newest release", () => {
    expect(decideVersion({ onMain: "2.0.9", released: ["2.0.9", "2.0.8"] })).toMatchObject({ version: "2.0.10", bump: true });
    // Android alone having it is enough: one number must not mean two apps.
    expect(decideVersion({ onMain: "2.0.9", released: ["2.0.8", "2.0.9"] })).toMatchObject({ version: "2.0.10", bump: true });
    // Diverged stores converge on one number above the newer of the two.
    expect(decideVersion({ onMain: "2.0.7", released: ["2.0.9", "2.0.7"] })).toMatchObject({ version: "2.0.10", bump: true });
  });

  it("does not skip ahead to an unreleased draft's higher number -- the draft is renamed down instead", () => {
    // decideVersion no longer even sees drafts: only released versions and main's count.
    expect(decideVersion({ onMain: "2.0.9", released: ["2.0.9"] })).toMatchObject({ version: "2.0.10" });
  });

  it("honours a requested version, and refuses one that cannot ship", () => {
    const evidence = { onMain: "2.0.9", released: ["2.0.9"] };
    expect(decideVersion(evidence, "2.1.0")).toMatchObject({ version: "2.1.0", bump: true });
    expect(() => decideVersion(evidence, "2.0.9")).toThrow(/already released/);
    expect(() => decideVersion(evidence, "2.0.8")).toThrow(/not newer/);
    expect(() => decideVersion(evidence, "v2.1")).toThrow(/dotted numeric/);
    expect(() => decideVersion({ onMain: "2.0.12", released: ["2.0.9"] }, "2.0.11")).toThrow(/older than main/);
  });
});

describe("a mobile-version.txt that holds no version", () => {
  const broken = { onMain: "2.0.x", released: [] };
  it("is refused, not shipped", () => expect(() => decideVersion(broken)).toThrow("main's mobile-version.txt says '2.0.x', which is not a dotted numeric version"));
  it("is replaced by a version asked for", () => expect(decideVersion(broken, "2.1.0")).toMatchObject({ version: "2.1.0", bump: true }));
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { notesFiles, notesFrom as from, readNotesDir } from "../../src/mobile-release/notes.js";
import { notesFrom } from "../kinowo.js";

describe("notesFrom", () => {
  it("refuses a locale neither the release nor the product has text for, rather than shipping none", () => {
    const notes = from(new Map(), { pl: "Poprawki." });
    expect(notes("pl-PL")).toBe("Poprawki.");
    expect(from(new Map(), { en: "Fixes." })("fr-FR")).toBe("Fixes.");
    expect(() => notes("fr-FR")).toThrow("no \"What's new\" text for fr-FR");
  });
});

describe("notesFiles", () => {
  it("keys the trimmed text by locale, without the .txt suffix", () => {
    const files = notesFiles("/notes", new Map([["pl.txt", "  Nowe.\n"], ["en-US.txt", "New."]]));
    expect([...files]).toEqual([["pl", "Nowe."], ["en-US", "New."]]);
    expect(notesFrom(files)("pl-PL")).toBe("Nowe.");
  });

  it("refuses an empty file, naming it", () => {
    expect(() => notesFiles("/notes", new Map([["de.txt", " \n"]]))).toThrow("/notes/de.txt is empty");
  });
});

describe("readNotesDir", () => {
  it("reads the .txt files of a notes directory, by locale", async () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-"));
    writeFileSync(join(dir, "pl.txt"), "Nowe kina.\n");
    writeFileSync(join(dir, "draft.md"), "not a note");
    expect([...(await readNotesDir(dir))]).toEqual([["pl", "Nowe kina."]]);
    rmSync(dir, { recursive: true, force: true });
  });
});

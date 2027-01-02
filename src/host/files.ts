/**
 * The dashboard's own source tree, read and watched in ONE place: the design rules table names this module as the
 * adapter for files, so the deploy logic receives a reader and a watcher and a test passes its own.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { copyFile, link, mkdir, mkdtemp, open, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode, messageOf } from "./failures.js";

/** Every file directly in `dir` ending in `suffix`, by name, untrimmed. */
export async function readTextFilesEnding(dir: string, suffix: string): Promise<Map<string, string>> {
  const names = (await readdir(dir)).filter((name) => name.endsWith(suffix));
  return new Map(await Promise.all(names.map((name) => readFile(join(dir, name), "utf8").then((text) => [name, text] as const))));
}

/** An append-only log file held open: ONE handle, so lines land in the order they are appended. */
export interface LogFile {
  append(line: string): Promise<void>;
  close(): Promise<void>;
}

/** The files a release works in (its worktree, build logs, lock and copied properties). */
export interface WorkFiles {
  ensureDir(path: string): Promise<void>;
  exists(path: string): boolean;
  /** Rejects when `path` cannot be read. */
  readText(path: string): Promise<string>;
  copy(from: string, to: string): Promise<void>;
  /** Removes `path`; a file already gone is no failure. */
  remove(path: string): Promise<void>;
  /** Creates `path` holding `text` unless it exists already: whether it was created. The file appears with its whole
   * text in one step, so nobody reads it half made. Any other failure rejects. */
  createExclusive(path: string, text: string): Promise<boolean>;
  openLog(path: string): Promise<LogFile>;
  /** Creates `path` (and parents) readable by the owner alone. */
  ensurePrivateDir(path: string): Promise<void>;
  /** Writes `data` to `path`, readable by the owner alone. */
  writePrivate(path: string, data: string | Uint8Array): Promise<void>;
  /** Removes `path` and everything under it; nothing there is no failure. */
  removeTree(path: string): Promise<void>;
  /** A new empty directory under `root` named `prefix` plus a unique suffix; returns its path. */
  makeTempDir(root: string, prefix: string): Promise<string>;
}

/** The files one detached run keeps in its state directory (read and written synchronously, between polls). */
export interface RunFiles {
  /** The text of `path`, or null when it cannot be read (said, unless there is no such file). */
  readTextOrNull(path: string): string | null;
  writeText(path: string, text: string): void;
  ensureDir(path: string): void;
  /** Removes the file `path`; one already gone is no failure. */
  removeFile(path: string): void;
  removeTree(path: string): void;
  /** Opens `path` for appending (created if absent); returns a descriptor for `closeAppend`. */
  openAppend(path: string): number;
  closeAppend(handle: number): void;
}

export const nodeRunFiles: RunFiles = {
  readTextOrNull: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      if (errorCode(error) !== "ENOENT") console.warn(`could not read ${path}: ${messageOf(error)}`);
      return null;
    }
  },
  writeText: (path, text) => writeFileSync(path, text),
  ensureDir: (path) => void mkdirSync(path, { recursive: true }),
  removeFile: (path) => rmSync(path, { force: true }),
  removeTree: (path) => rmSync(path, { recursive: true, force: true }),
  openAppend: (path) => openSync(path, "a"),
  closeAppend: (handle) => closeSync(handle),
};

export const nodeFiles: WorkFiles = {
  ensureDir: async (path) => {
    await mkdir(path, { recursive: true });
  },
  exists: (path) => existsSync(path),
  readText: (path) => readFile(path, "utf8"),
  copy: (from, to) => copyFile(from, to),
  remove: (path) =>
    unlink(path).catch((error: unknown) => {
      if (errorCode(error) !== "ENOENT") throw error;
    }),
  createExclusive: async (path, text) => {
    // Written beside the name, then linked to it: `link` fails on an existing name, and never shows an empty file.
    const draft = `${path}.${randomUUID()}`;
    try {
      await writeFile(draft, text, { flag: "wx" });
      await link(draft, path);
      return true;
    } catch (error) {
      if (errorCode(error) === "EEXIST") return false;
      throw error;
    } finally {
      // Said, never thrown: a lock already linked must not read as not taken.
      await rm(draft, { force: true }).catch((error: unknown) => console.warn(`could not remove ${draft}: ${messageOf(error)}`));
    }
  },
  ensurePrivateDir: async (path) => {
    await mkdir(path, { recursive: true, mode: 0o700 });
  },
  writePrivate: (path, data) => writeFile(path, data, { mode: 0o600 }),
  removeTree: (path) => rm(path, { recursive: true, force: true }),
  makeTempDir: (root, prefix) => mkdtemp(join(root, prefix)),
  openLog: async (path) => {
    const file = await open(path, "a");
    return { append: (line) => file.appendFile(`${line}\n`), close: () => file.close() };
  },
};

/**
 * `scripts/mobile-ship.sh` -- release main's app code to the App Store and Google Play in one go.
 * See release.ts for the order of the steps and plan.ts for how the version is chosen. A product's
 * entry point calls `mobileShip` with its config and the command line.
 */
import { parseArgs } from "node:util";
import { languages, type MobileProject } from "../config.js";
import { liveDeps } from "./live-deps.js";
import { notesFrom, readNotesDir } from "./notes.js";
import { PLATFORMS, type Platform } from "./plan.js";
import { release } from "./release.js";

/** `--help`'s text; the example note files are the product's first two languages. */
export const usage = ([first, second]: readonly string[], appRoot: string): string => `usage: ${appRoot}scripts/mobile-ship.sh [--dry-run] [--version X.Y.Z] [--force] [--only ios|android] [--notes-dir DIR]

  --dry-run         inspect both stores and print the plan; change nothing
  --version X.Y.Z   ship under this version instead of the one picked automatically
  --force           ship even when ios/, android/ and mobile-version.txt are unchanged
  --only STORE      release to one store (ios or android) and leave the other exactly as it is
  --notes-dir DIR   "What's new" text: DIR/<locale>.txt or DIR/<language>.txt (${first}.txt, ${second}.txt, ...);
                    without it, empty App Store locales and Play get a generic "bug fixes" line`;

/** The command line, or the exit that answers a request for help or a bad `--only`. */
function readOptions(project: MobileProject, args: readonly string[]) {
  const { values } = parseArgs({
    args: [...args],
    options: {
      "dry-run": { type: "boolean", default: false },
      version: { type: "string" },
      force: { type: "boolean", default: false },
      only: { type: "string" },
      "notes-dir": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(usage(languages(project), project.appRoot));
    process.exit(0);
  }
  if (values.only !== undefined && !(PLATFORMS as readonly string[]).includes(values.only)) {
    console.error(`✗ --only takes ${PLATFORMS.join(" or ")}, not ${values.only}`);
    process.exit(2);
  }
  const only = values.only as Platform | undefined;
  return { values, only };
}

export async function mobileShip(project: MobileProject, args: readonly string[]): Promise<void> {
  const { values, only } = readOptions(project, args);

  const notesDir = values["notes-dir"];
  try {
    await release(await liveDeps(project), {
      dryRun: values["dry-run"],
      ...(values.version ? { requested: values.version } : {}),
      force: values.force,
      ...(only ? { only } : {}),
      notes: notesFrom(notesDir ? await readNotesDir(notesDir) : new Map(), project.genericNotes),
      overwriteNotes: notesDir !== undefined,
    });
  } catch (error) {
    console.error(`✗ ${(error as Error).message}`);
    process.exit(1);
  }
}

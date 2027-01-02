/**
 * `scripts/mobile-ship.sh` -- release main's app code to the App Store and Google Play in one go.
 * See release.ts for the order of the steps and plan.ts for how the version is chosen. A product's
 * entry point calls `mobileShip` with its config and the command line.
 */
import { parseArgs } from "node:util";
import { languages, type MobileProject } from "../config.js";
import { messageOf } from "../host/failures.js";
import { liveDeps } from "./live-deps.js";
import { notesFrom, readNotesDir } from "./notes.js";
import { PLATFORMS, type Platform } from "./plan.js";
import { release, type ReleaseOptions } from "./release.js";

/** `--help`'s text; the example note files are the product's first two languages. */
export const usage = ([first, second]: readonly string[], appRoot: string): string => `usage: ${appRoot}scripts/mobile-ship.sh [--dry-run] [--version X.Y.Z] [--force] [--only ios|android] [--notes-dir DIR]

  --dry-run         inspect both stores and print the plan; change nothing
  --version X.Y.Z   ship under this version instead of the one picked automatically
  --force           ship even when ios/, android/ and mobile-version.txt are unchanged
  --only STORE      release to one store (ios or android) and leave the other exactly as it is
  --notes-dir DIR   "What's new" text: DIR/<locale>.txt or DIR/<language>.txt (${first}.txt, ${second}.txt, ...);
                    without it, empty App Store locales and Play get a generic "bug fixes" line`;

/** What the command line asks for. */
type Command =
  | { readonly kind: "help" }
  | { readonly kind: "unknown store"; readonly only: string }
  | { readonly kind: "ship"; readonly options: Pick<ReleaseOptions, "dryRun" | "requested" | "force" | "only">; readonly notesDir: string | undefined };

const isPlatform = (value: string): value is Platform => PLATFORMS.some((platform) => platform === value);

/** The command line read, nothing else done; an unknown option throws. */
function commandOf(args: readonly string[]): Command {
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
  if (values.help) return { kind: "help" };
  const { only } = values;
  if (only !== undefined && !isPlatform(only)) return { kind: "unknown store", only };
  const options = {
    dryRun: values["dry-run"],
    ...(values.version ? { requested: values.version } : {}),
    force: values.force,
    ...(only ? { only } : {}),
  };
  return { kind: "ship", options, notesDir: values["notes-dir"] };
}

/** Answers a command line that releases nothing, and exits. */
function answer(project: MobileProject, command: Exclude<Command, { kind: "ship" }>): never {
  if (command.kind === "help") {
    console.log(usage(languages(project), project.appRoot));
    process.exit(0);
  }
  console.error(`✗ --only takes ${PLATFORMS.join(" or ")}, not ${command.only}`);
  process.exit(2);
}

async function ship(project: MobileProject, { options, notesDir }: Extract<Command, { kind: "ship" }>): Promise<void> {
  await release(await liveDeps(project), {
    ...options,
    notes: notesFrom(notesDir ? await readNotesDir(notesDir) : new Map(), project.genericNotes),
    overwriteNotes: notesDir !== undefined,
  });
}

const fail = (error: unknown): never => {
  console.error(`✗ ${messageOf(error)}`);
  process.exit(1);
};

export async function mobileShip(project: MobileProject, args: readonly string[]): Promise<void> {
  const command = commandOf(args);
  if (command.kind !== "ship") return answer(project, command);
  await ship(project, command).catch(fail);
}

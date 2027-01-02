/**
 * The mobile page in the browser: re-render every pushed snapshot with the server's own view, and
 * the Refresh, vault-unlock and release buttons.
 */
import type { MobileState } from "../src/mobile/model.js";
import { renderMobile } from "../src/mobile/view.js";
import { connect } from "fleetkit/web/live";
import { field, isObject, textField } from "../src/host/json.js";
import { browserFetch, browserNow } from "./browser.js";

export interface Deps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** Epoch ms, for the ages in the re-rendered page. */
  now: () => number;
}

const deps: Deps = { fetch: browserFetch, now: browserNow };

/** How often the ages on the page are redrawn between snapshots. */
const AGE_TICK_MS = 30_000;

/** Tests only. */
export function setDeps(next: Partial<Deps>): void {
  Object.assign(deps, next);
}

/** The "What's new" text typed so far, by language. */
function typedNotes(): Record<string, string> {
  const notes: Record<string, string> = {};
  for (const box of document.querySelectorAll<HTMLTextAreaElement>("textarea[data-notes]")) {
    if (box.dataset.notes && box.value.trim()) notes[box.dataset.notes] = box.value;
  }
  return notes;
}

export function applySnapshot(state: MobileState): void {
  const app = document.getElementById("app");
  if (!app) return;
  // Every snapshot redraws the page, the boxes with it: what was typed is put back.
  const typed = typedNotes();
  app.innerHTML = renderMobile(state, deps.now()).__raw;
  for (const [language, text] of Object.entries(typed)) {
    const box = app.querySelector<HTMLTextAreaElement>(`textarea[data-notes=${language}]`);
    if (box) box.value = text;
  }
}

/** Asks for a rebuild; the result arrives as a snapshot, which re-renders the page by itself. */
export async function refresh(): Promise<void> {
  const note = document.getElementById("refreshnote");
  if (note) note.textContent = "rebuilding…";
  try {
    await deps.fetch("/mobile/refresh", { method: "POST" });
  } catch {
    if (note) note.textContent = "could not reach the dashboard";
  }
}

/** What a button's POST answers: started, or why not. A body that is no object throws, as no answer. */
type Answer = { readonly kind: "done" } | { readonly kind: "refused"; readonly why: string };

function answerFrom(body: unknown): Answer {
  if (!isObject(body)) throw new Error("the dashboard's answer is not an object");
  return body["ok"] ? { kind: "done" } : { kind: "refused", why: textField(body, "error") ?? "unknown" };
}

/** Asks the dashboard to unlock the vault for itself (a Touch ID dialog on this Mac); a rebuild follows. */
export async function unlockVault(): Promise<void> {
  const note = document.getElementById("refreshnote");
  if (note) note.textContent = "waiting for Touch ID…";
  try {
    const body: unknown = await (await deps.fetch("/mobile/unlock-vault", { method: "POST" })).json();
    const answer = answerFrom(body);
    if (note) note.textContent = answer.kind === "done" ? "unlocked, rebuilding…" : `unlock failed: ${answer.why}`;
  } catch {
    if (note) note.textContent = "could not reach the dashboard";
  }
}

/** Starts the release script's dry run ("plan") or, under a fresh plan, the release itself. */
export async function release(mode: "plan" | "release"): Promise<void> {
  const note = document.getElementById("refreshnote");
  if (note) note.textContent = mode === "plan" ? "starting the dry run…" : "starting the release…";
  try {
    const response = await deps.fetch("/mobile/release", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(mode === "release" ? { mode, notes: typedNotes() } : { mode }) });
    const body: unknown = await response.json();
    const answer = answerFrom(body);
    if (note) note.textContent = answer.kind === "done" ? "" : `could not start: ${answer.why}`;
  } catch {
    if (note) note.textContent = "could not reach the dashboard";
  }
}

const ACTIONS: Readonly<Record<string, () => Promise<void>>> = {
  refresh,
  "unlock-vault": unlockVault,
  "release-plan": () => release("plan"),
  release: () => release("release"),
};

const isState = (value: unknown): value is MobileState => Array.isArray(field(value, "platforms"));

/** The state the server rendered the page from, as its `#initial` script holds it. */
function initialState(): MobileState | null {
  const text = document.getElementById("initial")?.textContent;
  if (!text) return null;
  const page: unknown = JSON.parse(text);
  const state = field(page, "state");
  return isState(state) ? state : null;
}

export function start(): void {
  let latest = initialState();
  document.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-action]") : null;
    const action = button && !button.disabled ? ACTIONS[button.dataset["action"] ?? ""] : undefined;
    if (action) void action();
  });
  connect<MobileState>("mobile", (snapshot) => {
    latest = snapshot.state;
    applySnapshot(latest);
  });
  // The "built … ago" line ages between snapshots; re-render it from the state already held.
  setInterval(() => {
    if (latest) applySnapshot(latest);
  }, AGE_TICK_MS);
}

if (typeof document !== "undefined" && document.body?.dataset["page"] === "mobile" && document.getElementById("initial")) start();

import type { FastifyInstance } from "fastify";
import { fileURLToPath } from "node:url";
import type { Page } from "fleetkit/page";
import { systemClock } from "../host/system.js";
import type { MobileLive } from "./live.js";
import type { MobileState } from "./model.js";
import type { ReleaseRuns } from "./release-run.js";
import { renderMobile } from "./view.js";

export type WakeSource = { readonly onWake: (listener: () => void) => void };

export type MobilePage = Page<MobileState> & { live: MobileLive };

const web = (file: string): string => fileURLToPath(new URL(`../../web/${file}`, import.meta.url));
/** The page's browser entry and stylesheet, shipped here (Page.script / Page.stylesheet). */
const MOBILE_SCRIPT = web("mobile.ts");
const MOBILE_STYLESHEET = web("mobile.css");

export function createMobilePage(
  wake: WakeSource,
  live: MobileLive,
  unlockVault: () => Promise<void>,
  releases: ReleaseRuns,
): MobilePage {
  // A sleep outlives the 10-minute timer; the page re-reads the stores as soon as the Mac wakes.
  wake.onWake(() => void live.rebuild());
  return {
    name: "mobile",
    path: "/mobile",
    title: "Mobile releases",
    store: live.store,
    live,
    script: MOBILE_SCRIPT,
    stylesheet: MOBILE_STYLESHEET,
    start: () => {
      live.start();
      releases.resume();
    },
    stop: () => {
      live.stop();
      releases.stop();
    },
    renderBody: (snapshot) => renderMobile(snapshot.state, systemClock()).__raw,
    routes: (app) => mobileRoutes(app, live, unlockVault, releases),
  };
}

/** The page's buttons: refresh, the vault's Touch ID unlock and the release runs. */
function mobileRoutes(app: FastifyInstance, live: MobileLive, unlockVault: () => Promise<void>, releases: ReleaseRuns): void {
  // Starts a build and answers at once: the new state reaches every tab over the event stream,
  // so the wait is visible on the page rather than in a request somebody is staring at.
  app.post("/mobile/refresh", async () => {
    void live.rebuild();
    return { ok: true };
  });
  // Pops a Touch ID dialog on this Mac naming the dashboard's own process; the grant lasts until
  // the dashboard restarts. Answers once the person has touched the sensor (or refused).
  app.post("/mobile/unlock-vault", async () => {
    try {
      await unlockVault();
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    void live.rebuild();
    return { ok: true };
  });
  // The release button: `{"mode": "plan"}` is the dry run, `{"mode": "release", "notes": {"pl": …}}` ships under a
  // fresh plan. Answers once the run has started; its output reaches the page as snapshots, and
  // the run outlives this process (see release-run.ts).
  app.post<{ Body: { mode?: unknown; notes?: unknown } }>("/mobile/release", async (request, reply) => {
    const { mode, notes } = request.body ?? {};
    if (mode !== "plan" && mode !== "release") return reply.code(400).send({ error: "mode must be plan or release" });
    if (notes !== undefined && (typeof notes !== "object" || notes === null)) return reply.code(400).send({ error: "notes must be an object" });
    const answer = releases.start(mode, (notes ?? {}) as Record<string, unknown>);
    return reply.code(answer.status).send(answer.payload);
  });
}

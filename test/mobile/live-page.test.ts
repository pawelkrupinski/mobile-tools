import Fastify from "fastify";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RETRY_FLOOR_MS } from "../../src/mobile/build.js";
import { liveOver, SELF_RESTART_AFTER, SELF_RESTART_GRACE_MS } from "../../src/mobile/live.js";
import type { MobileState } from "../../src/mobile/model.js";
import type { ReleaseRuns } from "../../src/mobile/release-run.js";
import { createMobilePage as pageOver } from "../../src/mobile/page.js";
import { MobileLive } from "../kinowo.js";
import { allFailed, NOW, state, upToDate } from "./states.js";

let errors: string[];
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  errors = [];
  vi.spyOn(console, "error").mockImplementation((line: string) => void errors.push(line));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function liveWith(next: () => MobileState) {
  let builds = 0;
  let restarts = 0;
  const live = new MobileLive({
    now: () => NOW,
    build: async () => {
      builds++;
      return next();
    },
    restart: () => restarts++,
  });
  return { live, builds: () => builds, restarts: () => restarts };
}

describe("the rebuild timer", () => {
  it("is not armed by a Refresh on a page that was never started", async () => {
    const page = liveWith(allFailed);
    await page.live.rebuild();
    await vi.advanceTimersByTimeAsync(RETRY_FLOOR_MS * 3);
    expect(page.builds()).toBe(1);
  });

  it("is cancelled by stop", async () => {
    const page = liveWith(allFailed);
    page.live.start();
    await vi.advanceTimersByTimeAsync(0);
    page.live.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(RETRY_FLOOR_MS * 3);
    expect(page.builds()).toBe(1);
  });

  it("is not armed again by a build that finishes after stop", async () => {
    const page = liveWith(allFailed);
    page.live.start();
    page.live.stop();
    await vi.advanceTimersByTimeAsync(RETRY_FLOOR_MS * 3);
    expect(page.builds()).toBe(1);
  });

  it("starts over from a Refresh, so one pressed half way does not leave two running", async () => {
    const page = liveWith(allFailed);
    page.live.start();
    await vi.advanceTimersByTimeAsync(RETRY_FLOOR_MS / 2);
    await page.live.rebuild();
    await vi.advanceTimersByTimeAsync(RETRY_FLOOR_MS / 2);
    expect(page.builds()).toBe(2);
    page.live.stop();
  });
});

describe("what the operator is told", () => {
  it("shows a failed first build as ready with its error, and logs it", async () => {
    const page = liveWith(() => {
      throw new Error("git exploded");
    });
    await page.live.rebuild();
    expect(page.live.store.get().state).toMatchObject({ ready: true, buildError: "Error: git exploded" });
    expect(errors).toEqual(["mobile dashboard: build failed: Error: git exploded"]);
  });

  it("restarts once however many more builds fail, saying when", async () => {
    const page = liveWith(allFailed);
    page.live.consecutiveNetworkFailures = SELF_RESTART_AFTER - 1;
    await page.live.rebuild();
    await page.live.rebuild();
    await vi.advanceTimersByTimeAsync(SELF_RESTART_GRACE_MS);
    expect(page.restarts()).toBe(1);
    expect(errors).toEqual([`mobile dashboard: ${SELF_RESTART_AFTER} consecutive network-level failures on every platform, restarting in 2s for launchd to relaunch`]);
  });
});

describe("the live page over a product's sources", () => {
  it("starts with the product's languages and builds from its sources on the system clock", async () => {
    const down = async () => ({ error: "offline", networkError: true });
    const live = liveOver(
      { run: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false }), repoDir: "/repo", ios: down, android: down, now: () => NOW, languages: ["pl"], appRoot: "mobile/", sharedPaths: [] },
      () => {},
    );
    expect(live.store.get().state).toMatchObject({ ready: false, languages: ["pl"], appRoot: "mobile/" });
    await live.rebuild();
    expect(live.store.get().state.platforms.map((platform) => platform.name)).toEqual(["iOS", "Android"]);
    expect(live.store.get().changedAt).toBe(NOW);
  });
});

describe("the page the dashboard serves", () => {
  const runs = () => {
    const calls: unknown[] = [];
    const releases = {
      resume: () => void calls.push("resume"),
      stop: () => void calls.push("stop"),
      start: (mode: string, notes: unknown) => {
        calls.push([mode, notes]);
        return { status: 202, payload: { ok: true } };
      },
    } as unknown as ReleaseRuns;
    return { calls, releases };
  };

  it("ships its own script and stylesheet and renders the state held", async () => {
    const page = liveWith(() => state([upToDate("Android", "2.0.9")]));
    await page.live.rebuild();
    const mobile = pageOver({ onWake: () => {} }, page.live, async () => {}, runs().releases);
    expect([mobile.script, mobile.stylesheet].map((path) => [basename(String(path)), existsSync(String(path))])).toEqual([["mobile.ts", true], ["mobile.css", true]]);
    expect(mobile.renderBody?.(page.live.store.get())).toContain("2.0.9");
  });

  it("starts by building and picking up a running release, and stops both", async () => {
    const page = liveWith(allFailed);
    const { calls, releases } = runs();
    const mobile = pageOver({ onWake: () => {} }, page.live, async () => {}, releases);
    void mobile.start?.();
    await vi.advanceTimersByTimeAsync(0);
    expect([page.builds(), calls]).toEqual([1, ["resume"]]);
    mobile.stop?.();
    await vi.advanceTimersByTimeAsync(RETRY_FLOOR_MS * 2);
    expect([page.builds(), calls]).toEqual([1, ["resume", "stop"]]);
  });

  it("hands a release its notes, and refuses a mode or notes it cannot read, starting nothing", async () => {
    vi.useRealTimers(); // Fastify reads a request body on real timers
    const { calls, releases } = runs();
    const mobile = pageOver({ onWake: () => {} }, liveWith(allFailed).live, async () => {}, releases);
    const app = Fastify();
    mobile.routes?.(app);
    const post = async (payload?: object) => {
      const reply = await app.inject({ method: "POST", url: "/mobile/release", ...(payload ? { payload } : {}) });
      return [reply.statusCode, reply.json<unknown>()];
    };
    expect(await post({ mode: "release", notes: { en: "New cities." } })).toEqual([202, { ok: true }]);
    expect(await post({ mode: "plan" })).toEqual([202, { ok: true }]);
    expect(await post({ mode: "ship" })).toEqual([400, { error: "mode must be plan or release" }]);
    expect(await post()).toEqual([400, { error: "mode must be plan or release" }]);
    expect(await post({ mode: "release", notes: "New cities." })).toEqual([400, { error: "notes must be an object" }]);
    expect(calls).toEqual([["release", { en: "New cities." }], ["plan", {}]]);
    await app.close();
  });
});

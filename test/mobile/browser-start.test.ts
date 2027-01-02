// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOW, state, upToDate } from "./states.js";
import { emptyMobileState } from "../kinowo.js";

// Each case loads the page's script afresh, as a browser opening a page does.
const opened: string[] = [];
class CountingEventSource {
  constructor(url: string) {
    opened.push(url);
  }
  addEventListener(): void {}
}

const snapshot = () => JSON.stringify({ version: 1, changedAt: NOW, checkedAt: NOW, state: emptyMobileState() });
const initial = () => `<script id=initial type="application/json">${snapshot()}</script>`;
const load = () => import("../../web/mobile.js");
const note = () => document.getElementById("refreshnote")?.textContent;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("EventSource", CountingEventSource);
  opened.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  delete document.body.dataset["page"];
});

describe("loading the script", () => {
  it("follows the snapshots on the mobile page", async () => {
    document.body.dataset["page"] = "mobile";
    document.body.innerHTML = initial();
    await load();
    expect(opened).toEqual(["/events/mobile"]);
  });

  it.each([
    ["another page", "fleet", initial],
    ["the mobile page with no state to start from", "mobile", () => "<main id=app></main>"],
  ])("does nothing on %s", async (_, page, body) => {
    document.body.dataset["page"] = page;
    document.body.innerHTML = body();
    await load();
    expect(opened).toEqual([]);
  });

  it("does nothing in a document that has no body yet", async () => {
    const body = document.body;
    body.remove();
    try {
      await expect(load()).resolves.toBeDefined();
    } finally {
      document.documentElement.append(body);
    }
  });

  it("asks the dashboard with the browser's own fetch and clock unless told otherwise", async () => {
    const posted = vi.fn<typeof fetch>(async () => new Response());
    vi.stubGlobal("fetch", posted);
    const { applySnapshot, refresh } = await load();
    await refresh();
    expect(posted).toHaveBeenCalledWith("/mobile/refresh", { method: "POST" });
    document.body.innerHTML = "<main id=app></main>";
    applySnapshot(state([upToDate("Android")], { builtAt: NOW - 120_000 }));
    expect(document.getElementById("app")?.textContent).toContain("2m ago");
  });

  it("keeps the page as the server drew it while there is no state to redraw from", async () => {
    document.body.innerHTML = "<main id=app>server's page</main>";
    const { start } = await load();
    start();
    vi.advanceTimersByTime(60_000);
    expect(document.getElementById("app")?.textContent).toBe("server's page");
  });
});

describe("a page missing a part", () => {
  const answering = (body: unknown) => async () => ({ json: async () => body }) as Response;

  it("still asks the dashboard when there is nowhere to say how it went", async () => {
    const { refresh, release, unlockVault, applySnapshot, setDeps } = await load();
    const asked: string[] = [];
    setDeps({ fetch: async (url) => (asked.push(url), answering({ ok: false })()) });
    await refresh();
    await unlockVault();
    await release("plan");
    applySnapshot(emptyMobileState());
    setDeps({ fetch: () => Promise.reject(new Error("offline")) });
    await expect(Promise.all([refresh(), unlockVault(), release("release")])).resolves.toHaveLength(3);
    expect(asked).toEqual(["/mobile/refresh", "/mobile/unlock-vault", "/mobile/release"]);
  });

  it("says a refresh could not reach the dashboard", async () => {
    document.body.innerHTML = "<span id=refreshnote></span>";
    const { refresh, setDeps } = await load();
    setDeps({ fetch: () => Promise.reject(new Error("offline")) });
    await refresh();
    expect(note()).toBe("could not reach the dashboard");
  });

  it("takes an answer that is not an object for no answer", async () => {
    document.body.innerHTML = "<span id=refreshnote></span>";
    const { unlockVault, setDeps } = await load();
    setDeps({ fetch: answering("Bad Gateway") });
    await unlockVault();
    expect(note()).toBe("could not reach the dashboard");
  });
});

describe("the notes typed for a release", () => {
  const box = (language: string) => document.querySelector<HTMLTextAreaElement>(`textarea[data-notes=${language}]`);

  it("are sent with the release as JSON, leaving out a box holding only spaces", async () => {
    document.body.innerHTML = `<textarea data-notes=pl>  </textarea><textarea data-notes=en>New cities.</textarea>`;
    const { release, setDeps } = await load();
    const sent: RequestInit[] = [];
    setDeps({ fetch: async (_, init) => (sent.push(init ?? {}), { json: async () => ({ ok: true }) } as Response) });
    await release("release");
    expect(sent).toEqual([{ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "release", notes: { en: "New cities." } }) }]);
  });

  it("are dropped quietly when the redrawn page has no box for them", async () => {
    document.body.innerHTML = `<main id=app><textarea data-notes=pl>Nowe miasta.</textarea></main>`;
    const { applySnapshot } = await load();
    applySnapshot(emptyMobileState());
    expect(box("pl")).toBeNull();
  });
});

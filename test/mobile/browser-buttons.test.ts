// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setDeps, start } from "../../web/mobile.js";
import { browserFetch, browserNow } from "../../web/browser.js";
import { NOW } from "./states.js";

class SilentEventSource {
  addEventListener(): void {}
}

/** What the dashboard's POSTs answer with next: a body, or a failure to reach it. */
let reply: () => unknown;
const button = (action: string, attributes = "") => `<button data-action=${action} ${attributes}><b>${action}</b></button>`;
const page = () => `<span id=refreshnote></span>${["refresh", "unlock-vault", "release-plan", "release"].map((action) => button(action)).join("")}`;

beforeAll(() => {
  (globalThis as unknown as { EventSource: unknown }).EventSource = SilentEventSource;
  setDeps({ now: () => NOW, fetch: async () => ({ json: async () => reply() }) as Response });
  start();
});
beforeEach(() => {
  document.body.innerHTML = page();
});
afterAll(() => {
  document.body.innerHTML = "";
});

const note = () => document.getElementById("refreshnote")?.textContent;
const press = (action: string) => document.querySelector<HTMLElement>(`button[data-action=${action}] b`)?.click();
const pressed = async (action: string, answer: () => unknown) => {
  reply = answer;
  press(action);
  await new Promise((settled) => setTimeout(settled, 0));
  return note();
};
const unreachable = () => {
  throw new Error("offline");
};

describe("what the buttons say of the dashboard's answer", () => {
  it.each([
    ["unlock-vault", { ok: true }, "unlocked, rebuilding…"],
    ["unlock-vault", { ok: false, error: "refused" }, "unlock failed: refused"],
    ["unlock-vault", { ok: false }, "unlock failed: unknown"],
    ["release-plan", { ok: true }, ""],
    ["release-plan", { error: "a dry run is already running" }, "could not start: a dry run is already running"],
    ["release", {}, "could not start: unknown"],
  ])("%s answered %o says %s", async (action, body, said) => {
    expect(await pressed(action, () => body)).toBe(said);
  });

  it.each(["unlock-vault", "release-plan", "release"])("%s says the dashboard could not be reached, on no answer or one that is no object", async (action) => {
    expect(await pressed(action, unreachable)).toBe("could not reach the dashboard");
    expect(await pressed(action, () => null)).toBe("could not reach the dashboard");
  });

  it("says what it is starting while it waits", () => {
    reply = () => ({ ok: true });
    press("release-plan");
    expect(note()).toBe("starting the dry run…");
    press("release");
    expect(note()).toBe("starting the release…");
  });

  it("does nothing on a disabled button or elsewhere", async () => {
    document.body.innerHTML = `<span id=refreshnote></span>${button("refresh", "disabled")}<p>text</p>`;
    press("refresh");
    document.querySelector("p")?.click();
    expect(note()).toBe("");
  });
});

describe("the browser's own clock and fetch", () => {
  it("are the ones it has", async () => {
    vi.useFakeTimers({ now: NOW });
    expect(browserNow()).toBe(NOW);
    vi.useRealTimers();
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ status: 204 } as Response);
    expect(await browserFetch("/x", { method: "POST" })).toEqual({ status: 204 });
    expect(spy).toHaveBeenCalledWith("/x", { method: "POST" });
    spy.mockRestore();
  });
});

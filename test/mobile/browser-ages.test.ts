// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { setDeps, start } from "../../web/mobile.js";
import { NOW, state, upToDate } from "./states.js";
import { emptyMobileState } from "../kinowo.js";

class SilentEventSource {
  static last: SilentEventSource | null = null;
  push: (data: string) => void = () => {};
  constructor() {
    SilentEventSource.last = this;
  }
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    if (type === "snapshot") this.push = (data) => listener({ data } as MessageEvent<string>);
  }
}

afterEach(() => vi.useRealTimers());

describe("the page's ages between snapshots", () => {
  it("re-renders every 30 seconds from the newest state held: the server's first, then the last pushed", () => {
    vi.useFakeTimers();
    (globalThis as unknown as { EventSource: unknown }).EventSource = SilentEventSource;
    const first = { version: 1, changedAt: NOW, checkedAt: NOW, state: emptyMobileState() };
    document.body.innerHTML = `<main id=app></main><script id=initial type="application/json">${JSON.stringify(first)}</script>`;
    setDeps({ now: () => NOW });
    const text = () => document.getElementById("app")?.textContent;
    const wipe = () => document.getElementById("app")?.replaceChildren();
    start();

    vi.advanceTimersByTime(30_000);
    expect(text()).toContain("for the first time");

    SilentEventSource.last?.push(JSON.stringify({ ...first, version: 2, state: state([upToDate("Android", "2.0.9")]) }));
    wipe();
    vi.advanceTimersByTime(30_000);
    expect(text()).toContain("2.0.9");
  });
});

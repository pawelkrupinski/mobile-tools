import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SECRETS_BIN } from "../../src/app-stores/vault.js";
import type { ReleaseRun } from "../../src/mobile/model.js";
import type { ReleaseRunsOptions } from "../../src/mobile/release-run.js";
import { mobileReleaseRuns, releaseEnvironment } from "../../src/mobile/release-wiring.js";
import { KINOWO, LANGUAGES, MobileLive, RELEASE_SECRET_NAMES } from "../kinowo.js";
import { NOW, state } from "./states.js";

// What the real runs are built with is kept instead of run: a run would start the vault CLI.
const built = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock("../../src/mobile/release-run.js", () => ({
  detachedProcessesOver: () => ({ spawn: () => 0, alive: () => false }),
  ReleaseRuns: class {
    constructor(options: unknown) {
      built.options.push(options);
    }
  },
}));

afterEach(() => vi.unstubAllEnvs());

describe("the environment a release run builds in", () => {
  it("names the Android SDK only where it is installed, and no empty PATH entry", () => {
    expect(releaseEnvironment(["/jdk"], (path) => path === "/jdk", "")).toEqual({ JAVA_HOME: "/jdk", PATH: "/jdk/bin" });
  });
});

describe("the page's release runs", () => {
  it("run the product's ship script under its vault keys, and show on its page what blocks and what runs", async () => {
    const jdk = mkdtempSync(join(tmpdir(), "jdk-"));
    writeFileSync(join(jdk, "release"), "");
    vi.stubEnv("PATH", "/usr/bin");
    const live = new MobileLive({ now: () => NOW, build: async () => state([], { blockers: ["the checkout is shallow"] }), restart: () => {} });
    const homes: string[] = [];
    mobileReleaseRuns({ ...KINOWO, appRoot: "mobile/", javaHomes: (home) => (homes.push(home), [jdk]) }, live);
    rmSync(jdk, { recursive: true, force: true });
    const [options] = built.options as ReleaseRunsOptions[];
    expect(homes).toEqual([homedir()]);
    expect(options).toMatchObject({
      script: "/repo/mobile/scripts/mobile-ship.sh",
      cwd: "/repo",
      env: { JAVA_HOME: jdk, PATH: expect.stringMatching(new RegExp(`^${jdk}/bin:/usr/bin$`)) as unknown },
      secrets: { bin: SECRETS_BIN, namespace: "movies", names: RELEASE_SECRET_NAMES },
      stateDir: "/state",
      languages: LANGUAGES,
    });
    expect(options?.blockers?.()).toEqual([]);
    await live.rebuild();
    expect(options?.blockers?.()).toEqual(["the checkout is shallow"]);
    const run: ReleaseRun = { mode: "plan", startedAt: NOW, lines: [], done: false, exit: null };
    options?.publish(run);
    expect(live.store.get().state.release).toEqual(run);
  });
});

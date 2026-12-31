/** The production page: a product's config wired to the real stores, git, vault and processes. */
import { vaultSecrets } from "../app-stores/vault.js";
import type { MobileProject } from "../config.js";
import type { Executor } from "../host/exec.js";
import type { HttpClient } from "../host/http.js";
import { liveOver } from "./live.js";
import { createMobilePage, type MobilePage, type WakeSource } from "./page.js";
import { mobileReleaseRuns } from "./release-wiring.js";
import { mobileSources } from "./sources.js";

export interface LiveMobilePage {
  readonly project: MobileProject;
  readonly wake: WakeSource;
  readonly run: Executor;
  readonly http: HttpClient;
  /** What a process whose every store read fails on the network does (see MobileLive): SIGTERM for
   * its supervisor to relaunch it, unless the host heals that another way. */
  readonly restart?: () => void;
}

/** The production page: real stores and git through `run` and `http`, the vault unlocked through `run`. */
export function createLiveMobilePage({ project, wake, run, http, restart }: LiveMobilePage): MobilePage {
  const live = liveOver(mobileSources(project, run, http), restart);
  return createMobilePage(wake, live, vaultSecrets(run, project.vault.namespace).unlock, mobileReleaseRuns(project, live));
}


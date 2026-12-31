/** The real sources: the product's checkout, App Store Connect and the Play Developer API. */
import { vaultSecrets } from "../app-stores/vault.js";
import { languages, type MobileProject } from "../config.js";
import type { Executor } from "../host/exec.js";
import { nodeFiles } from "../host/files.js";
import type { HttpClient } from "../host/http.js";
import { systemClock } from "../host/system.js";
import type { MobileSources } from "./build.js";
import { checkRepository } from "./repository.js";
import { storeReaders } from "./stores.js";

export function mobileSources(project: MobileProject, run: Executor, http: HttpClient): MobileSources {
  const { repoDir, appRoot, sharedPaths } = project;
  return {
    run,
    repoDir,
    ...storeReaders(project, vaultSecrets(run, project.vault.namespace).get, http),
    now: systemClock,
    languages: languages(project),
    appRoot,
    sharedPaths,
    repository: () => checkRepository(run, (path) => nodeFiles.exists(path), project),
  };
}

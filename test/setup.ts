import { isolateGitEnvironment } from "./git-isolation.js";

// The throwaway repositories some suites build with real git must never reach the repository this
// checkout shares with other worktrees.
isolateGitEnvironment(process.env);

// The package takes its command runner and HTTP client as parameters, so a test passes its own; what
// is left is the global `fetch` behind the real client, refused here.
globalThis.fetch = async (input) => {
  throw new Error(`test tried to reach the network: ${input instanceof Request ? input.url : String(input)}`);
};

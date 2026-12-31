import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Sub-second tests flaked at the 5s default under runner contention; the budget is generous.
    testTimeout: 15_000,
    // No test may run a real command or reach the network: see test/setup.ts.
    setupFiles: ["test/setup.ts"],
    // fleetkit ships TypeScript source, so it is transformed like ours rather than loaded by Node.
    server: { deps: { inline: ["fleetkit"] } },
  },
});

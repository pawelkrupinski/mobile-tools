import { describe, expect, it } from "vitest";

describe("the page's script outside a browser", () => {
  it("loads without touching a document", async () => {
    await expect(import("../../web/mobile.js")).resolves.toBeDefined();
  });
});

import { describe, expect, it } from "vitest";
import { ago } from "../../src/mobile/age.js";

describe("an age on the page", () => {
  it.each([
    [0, "0s ago"],
    [89.9, "89s ago"],
    [90, "1m ago"],
    [5399, "89m ago"],
    [5400, "1h ago"],
    [7200, "2h ago"],
  ])("%s seconds on reads %s", (seconds, said) => expect(ago(1_000, 1_000 + seconds)).toBe(said));

  it("is never for no time at all", () => {
    expect([ago(0, 10), ago(null, 10), ago(undefined, 10)]).toEqual(["never", "never", "never"]);
  });
});

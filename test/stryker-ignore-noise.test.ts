// What the mutation run leaves out (stryker.config.json `ignorers`): log calls below ERROR, and nothing else.
import { describe, expect, it } from "vitest";
import { isLogCall } from "../stryker-ignore-noise.mjs";

const name = (value: string) => ({ type: "Identifier", name: value });
const call = (callee: object) => ({ type: "CallExpression", callee });
const method = (receiver: string, property: string) => call({ type: "MemberExpression", object: name(receiver), property: name(property) });

describe("the mutation run's ignored calls", () => {
  it.each([
    call(name("log")),
    method("console", "log"),
    method("console", "warn"),
    method("deps", "log"),
    method("pace", "log"),
    method("logger", "debug"),
  ])("ignores a log below error: %o", (node) => {
    expect(isLogCall(node)).toBe(true);
  });

  it.each([method("console", "error"), method("logger", "error"), method("toast", "info"), method("Math", "log"), call(name("report"))])(
    "mutates everything else: %o",
    (node) => {
      expect(isLogCall(node)).toBe(false);
    },
  );
});

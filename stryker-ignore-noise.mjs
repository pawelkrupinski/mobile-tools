// StrykerJS ignorer: log calls below ERROR are not mutated (rule: logs below ERROR are neither mutated nor tested; ERROR text stays
// mutated and asserted). Nothing else is ignored. A log is `log(...)`, or a below-error method of a receiver that logs here
// (`console`, a `logger`, the release lane's `deps` and `pace`); another receiver's `.info(...)` may be something a user sees.
import { declareValuePlugin, PluginKind } from "@stryker-mutator/api/plugin";

const LOG_RECEIVERS = new Set(["console", "logger", "deps", "pace"]);
const LOG_METHODS = new Set(["log", "info", "debug", "warn", "trace"]);

export const isLogCall = (node) =>
  node.type === "CallExpression" &&
  ((node.callee.type === "Identifier" && node.callee.name === "log") ||
    (node.callee.type === "MemberExpression" && LOG_RECEIVERS.has(node.callee.object.name) && LOG_METHODS.has(node.callee.property.name)));

export const strykerPlugins = [
  declareValuePlugin(PluginKind.Ignore, "noise", {
    shouldIgnore: (path) => (isLogCall(path.node) ? "log call below error level" : undefined),
  }),
];

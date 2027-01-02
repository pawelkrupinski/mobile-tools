// What a failure says, as values apart from the adapters that raise them: the error a non-2xx answer becomes, and the
// line a failed command is reported as.

/** The server answered, with a status that is not 2xx and that the caller did not accept. */
export class HttpError extends Error {
  constructor(readonly url: string, readonly status: number, body: string) {
    super(`HTTP ${status} from ${url}${body.trim() ? `: ${body.trim().slice(0, 300)}` : ""}`);
    this.name = "HttpError";
  }
}

/** Whether a write that failed with `error` may have been applied all the same: anything but the server refusing it
 * (a dropped connection, a timeout, a 5xx, an answer nobody can read). Unknown is never "it did not happen". */
export function mayHaveApplied(error: unknown): boolean {
  return !(error instanceof HttpError && error.status < 500);
}

/** What a finished command left: structurally a `CommandResult`. */
export interface FailedCommand {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/** One line for a command that timed out or exited non-zero: its last three lines of output. */
export function describeFailure(argv: readonly string[], result: FailedCommand): string {
  if (result.timedOut) return `${argv[0]} timed out`;
  const message = (result.stderr || result.stdout).trim().split("\n").slice(-3).join(" ");
  return `${argv[0]} exited ${result.code ?? "abnormally"}${message ? `: ${message}` : ""}`;
}

/** What a thrown value says. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The system or network code a thrown value carries (`ENOENT`, `ECONNRESET`), "" when it carries none. */
export function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
}

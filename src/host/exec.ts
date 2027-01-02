import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { errorCode, messageOf } from "./failures.js";
import { systemEnvironment } from "./system.js";

export interface CommandResult {
  /** Exit code; null when the process was killed (timeout) or could not start. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface CommandOptions {
  readonly timeoutMs: number;
  readonly cwd?: string;
  /** Written to stdin, then stdin is closed. Without it stdin is closed immediately -- an ssh that
   * inherits a live stdin swallows whatever follows it (a hand-deploy rule from the Python era). */
  readonly input?: string;
  /** Called per complete line of stdout+stderr as it arrives (a live job console). */
  readonly onLine?: (line: string) => void;
  /** "merged": stderr goes into stdout, in arrival order (the fleet consoles want one stream); the default keeps it apart. */
  readonly stderr?: "apart" | "merged";
  /** Added to this process's own environment for the child (secrets a build reads, never argv). */
  readonly env?: Readonly<Record<string, string>>;
}

/** Whether process `pid` is running (one of another user's counts: signalling it is refused, not absent). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

export type Executor = (argv: readonly string[], options: CommandOptions) => Promise<CommandResult>;

/**
 * How much of a STREAMED command's output its result keeps: the tail, behind a marker saying how much
 * went. A command with `onLine` has its every line delivered as it arrives, so the result needs only
 * enough for a failure's last lines -- kept whole, a 90-minute Gradle build or a runaway switch grew
 * the heap without bound beside a console that is capped (`LOG_LINE_CAP`).
 */
export const STREAMED_OUTPUT_CAP = 64 * 1024;

/** `buffer` with `chunk` added, cut to its last `cap` characters behind a truncation marker. */
export function keepTail(buffer: string, chunk: string, cap: number): string {
  const whole = buffer + chunk;
  if (whole.length <= cap) return whole;
  const marker = /^\[… (\d+) characters truncated …\]\n/.exec(whole);
  const dropped = (marker ? Number(marker[1]) : 0) + whole.length - (marker?.[0].length ?? 0) - cap;
  // The last `cap` characters never reach back into the marker: what follows one is already `cap` long.
  return `[… ${dropped} characters truncated …]\n${whole.slice(-cap)}`;
}

/**
 * Cuts each stream's chunks into complete lines for `onLine`, holding back a stream's unterminated
 * tail until its next chunk or `flush`. One partial-line buffer PER STREAM: shared, an unterminated
 * stdout chunk was glued onto the next stderr line, garbling exactly the interleaved output a switch
 * console shows.
 */
function lineSplitter(onLine: (line: string) => void) {
  const pending = { stdout: "", stderr: "" };
  return {
    push(stream: keyof typeof pending, chunk: string): void {
      const lines = (pending[stream] + chunk).split("\n");
      pending[stream] = String(lines.pop()); // split always leaves a last part
      for (const line of lines) onLine(line);
    },
    flush(): void {
      for (const rest of [pending.stdout, pending.stderr]) if (rest) onLine(rest);
    },
  };
}

/** SIGKILLs the process group `group`: whether there was one to kill. A refusal other than "no such group" is said. */
function killGroup(group: number): boolean {
  try {
    process.kill(-group, "SIGKILL");
    return true;
  } catch (error) {
    if (errorCode(error) !== "ESRCH") console.warn(`could not kill process group ${group}: ${messageOf(error)}`);
    return false;
  }
}

/** `stream` read as UTF-8 text: a character split between two chunks arrives whole, one cut off by the end as U+FFFD. */
function readText(stream: Readable, take: (text: string) => void): void {
  const decoder = new StringDecoder();
  stream.on("data", (chunk: Buffer) => take(decoder.write(chunk)));
  stream.on("end", () => take(decoder.end()));
}

/**
 * Run a command. NEVER THROWS: a process that could not start, exited non-zero or timed out is a
 * result the caller has to look at, which is the point -- nothing here can be swallowed by accident.
 */
const spawnWith = (running: Set<number>): Executor => (argv, options) =>
  new Promise((resolvePromise) => {
    const [command, ...args] = argv;
    if (!command) {
      resolvePromise({ code: null, stdout: "", stderr: "empty command", timedOut: false });
      return;
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ? { ...systemEnvironment(), ...options.env } : undefined,
      // ITS OWN PROCESS GROUP, so the timeout can kill everything it started: killing only the
      // direct child left a grandchild (npm ci's scripts, ssh's ProxyCommand) holding the pipes,
      // `close` never fired, and the result -- a job's `done`, its machine's slot -- never came.
      detached: true,
    });
    const group = child.pid;
    if (group) running.add(group);
    let stdout = "";
    let stderr = "";
    const append = (buffer: string, chunk: string) => (options.onLine ? keepTail(buffer, chunk, STREAMED_OUTPUT_CAP) : buffer + chunk);
    const lines = options.onLine ? lineSplitter(options.onLine) : undefined;
    let timedOut = false;
    readText(child.stdout, (chunk) => {
      stdout = append(stdout, chunk);
      lines?.push("stdout", chunk);
    });
    readText(child.stderr, (chunk) => {
      if (options.stderr === "merged") stdout = append(stdout, chunk);
      else stderr = append(stderr, chunk);
      lines?.push("stderr", chunk);
    });
    // A command that did not start never gets here: its error comes first.
    const timer = setTimeout(() => { timedOut = true; killGroup(Number(group)); }, options.timeoutMs);
    const ended = (): void => {
      clearTimeout(timer);
      running.delete(Number(group));
    };
    child.on("error", (error) => {
      ended();
      resolvePromise({ code: null, stdout, stderr: stderr + error.message, timedOut });
    });
    child.on("close", (code) => {
      ended();
      lines?.flush();
      resolvePromise({ code, stdout, stderr, timedOut });
    });
    child.stdin.on("error", () => {}); // a process that exits without reading stdin is not an error
    child.stdin.end(options.input ?? "");
  });

/** Runs commands, and can end the ones still running. */
export interface CommandRunner {
  readonly run: Executor;
  /**
   * Kill every command this runner started that is still running, with everything it started. For a
   * process about to exit: each child is in a process group of its own, so an exit leaves it
   * running -- an autodeploy restart mid-`nix eval` left the old eval beside the new process's.
   */
  readonly killRunning: () => number;
}

/** A runner over real processes; the composition root builds one and hands `run` down. */
export function createCommandRunner(): CommandRunner {
  /** The process groups of every command still running, so a shutdown can end them. */
  const running = new Set<number>();
  return {
    run: spawnWith(running),
    killRunning: () => {
      let killed = 0;
      for (const group of running) if (killGroup(group)) killed++;
      running.clear();
      return killed;
    },
  };
}

/** Starts `argv` in a session of its own, which outlives this process, its stdout and stderr on the descriptor `out`; returns its pid. */
export function spawnDetached(argv: readonly string[], options: { readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly out: number }): number {
  const [command, ...args] = argv;
  if (!command) throw new Error("empty command");
  const { cwd, env, out } = options;
  const child = spawn(command, args, { cwd, env: { ...systemEnvironment(), ...env }, detached: true, stdio: ["ignore", out, out] });
  // A start that failed is also emitted as an event, which unheard would end this whole process.
  child.on("error", (error) => console.warn(`could not start ${command}: ${error.message}`));
  child.unref();
  if (!child.pid) throw new Error(`could not start ${command}`);
  return child.pid;
}

/** Runs `argv` sharing this process's terminal, for as long as it takes (no timeout); resolves to its exit code. */
export const runOnTerminal = (argv: readonly string[], env: Readonly<Record<string, string>>): Promise<number> =>
  new Promise((resolve, reject) => {
    const [command, ...args] = argv;
    if (!command) {
      reject(new Error("empty command"));
      return;
    }
    const child = spawn(command, args, { stdio: "inherit", env: { ...systemEnvironment(), ...env } });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });

/** Ends this process the orderly way: SIGTERM, so the server drains running work and its supervisor relaunches it. */
export const restartSelf = (): void => void process.kill(process.pid, "SIGTERM");

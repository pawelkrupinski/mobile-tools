/** The Touch ID vault (~/projects/secrets) through its CLI, where the store keys live. */
import { homedir } from "node:os";
import { join } from "node:path";
import type { Executor } from "../host/exec.js";
import { systemExecutable, systemFileExists } from "../host/system.js";

export const SECRETS_BIN = join(homedir(), ".local", "bin", "secrets");

/** What the page says when the unlock failed because the process's own node binary is gone. */
export const BINARY_REPLACED_MESSAGE = "the dashboard's node binary was replaced: it is restarting";

/** The unlock's own error, or the explanation when it is the vault failing to identify a process whose binary is gone. */
export function explainUnlockFailure(message: string, binaryGone: boolean): string {
  return binaryGone && /could not identify caller process/i.test(message) ? BINARY_REPLACED_MESSAGE : message;
}

/** One secret by name; rejects with VaultLockedError or SecretMissingError. */
export type Secrets = (name: string) => Promise<string>;

/** The vault answered "locked": this process (its session anchor) has not been granted the namespace. */
export class VaultLockedError extends Error {
  constructor(name: string) {
    super(`${name}: the Touch ID vault is locked for this process`);
  }
}

/** Nothing to read: the key is not in the vault, or there is no vault CLI. The product is not set up. */
export class SecretMissingError extends Error {}

/** A secret handed in through the environment (`secrets run`) wins; the vault is asked only for the rest. */
export function secretsFromEnvironmentFirst(environment: Readonly<Record<string, string | undefined>>, vault: Secrets): Secrets {
  return async (name) => environment[name] || vault(name);
}

const VAULT_TIMEOUT_MS = 10_000;
/** Long enough for a person to notice the Touch ID dialog and touch the sensor. */
const UNLOCK_TIMEOUT_MS = 120_000;

export interface Vault {
  readonly get: Secrets;
  readonly unlock: () => Promise<void>;
}

/** Why a `secrets get` failed, as the error the page and the lane tell apart. */
function readFailure(name: string, stderr: string, code: number | null): Error {
  if (/locked/i.test(stderr)) return new VaultLockedError(name);
  const why = `could not read ${name} from the vault: ${stderr.trim() || `exit ${String(code)}`}`;
  return /not found|ENOENT/i.test(stderr) ? new SecretMissingError(why) : new Error(why);
}

/**
 * The vault pins an unlock to the asking process, so an always-on dashboard has an unlock of its own
 * (`unlock`, behind the page's button) that lasts while it runs; a release run from a terminal or
 * Claude session uses that session's.
 */
export function vaultSecrets(
  exec: Executor,
  namespace: string,
  bin: string = SECRETS_BIN,
  nodeBinaryGone: () => boolean = () => !systemFileExists(systemExecutable()),
): Vault {
  const get: Secrets = async (name) => {
    const result = await exec([bin, "get", namespace, name], { timeoutMs: VAULT_TIMEOUT_MS });
    if (result.code === 0) return result.stdout.trim();
    throw readFailure(name, result.stderr, result.code);
  };
  const unlock = async () => {
    const result = await exec([bin, "unlock", namespace], { timeoutMs: UNLOCK_TIMEOUT_MS });
    if (result.code === 0) return;
    const message = result.stderr.trim() || (result.timedOut ? "Touch ID prompt timed out" : `exit ${String(result.code)}`);
    throw new Error(explainUnlockFailure(message, nodeBinaryGone()));
  };
  return { get, unlock };
}

/**
 * For a run with a person at the machine (`scripts/android-signed`, from a terminal or the DevPanel):
 * a locked vault asks for Touch ID once, then reads again. The unlock and every later read come from
 * this same process, so the grant covers them all, and ends when the process exits.
 */
export function unlockingWhenLocked(vault: Vault): Secrets {
  let unlocking: Promise<void> | undefined;
  return async (name) => {
    try {
      return await vault.get(name);
    } catch (error) {
      if (!(error instanceof VaultLockedError)) throw error;
      unlocking ??= vault.unlock();
      await unlocking;
      return vault.get(name);
    }
  };
}

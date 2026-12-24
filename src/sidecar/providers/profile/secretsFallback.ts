/**
 * What a machine with no credential store does with a typed database password: keep it for the
 * session, or store it under the key the `legacy` state derives from the database.
 *
 * - `ask`: a `legacy` store that never stored a secret and has no recorded choice. The renderer
 *   asks at the first save, and until it has an answer a password is kept for the session.
 * - `session`: the user chose it. A save turns a stored password into a session one, as Save
 *   password off does, and the connection asks for it after a restart.
 * - `stored`: the user chose it, or the store already held a secret when this build first ran,
 *   so an existing install keeps working with no question.
 * - `null`: a credential store holds the key, or the key is missing (`degraded`, `mismatch`): the
 *   choice does not apply.
 *
 * Only the database password can be a session secret. The SSH password, the other connection
 * secrets and the MCP token are stored in every mode. The choice lives in one `kv` row, which this
 * module owns and writes only when the user chooses.
 */

import type { Database } from 'bun:sqlite';
import {
  countStoredPasswords,
  deleteStoredPasswords,
  type HeldPassword,
  hasStoredSecrets
} from '../../connections/storedPasswords';
import type { SecretsProvider, SecretsState } from '../../platform/secrets/secrets';

export type FallbackMode = 'ask' | 'session' | 'stored';
type FallbackChoice = Exclude<FallbackMode, 'ask'>;

export const FALLBACK_KEY = 'secrets.fallbackMode';

export function resolveFallbackMode(
  state: SecretsState,
  choice: string | null,
  storesSecrets: boolean
): FallbackMode | null {
  if (state !== 'legacy') return null;
  if (choice === 'session' || choice === 'stored') return choice;
  return storesSecrets ? 'stored' : 'ask';
}

/** Where a connection's session password goes: the profile service holds it per engine. */
export type HoldPassword = (password: HeldPassword) => void;

interface ProfileLike {
  providerId: string;
  savePassword?: boolean;
  native?: { auth?: { savePassword?: boolean | null } };
  secrets?: { password?: { action: string; persist?: boolean } };
}

/**
 * A profile save whose typed password is kept for the session: `persist` off and Save password
 * off, as the form sends them with Save password unticked. A save with no typed password is
 * answered as it came.
 */
export function sessionOnly<P extends ProfileLike>(profile: P): P {
  const password = profile.secrets?.password;
  if (password?.action !== 'set' || password.persist !== true) return profile;
  const secrets = { ...profile.secrets, password: { ...password, persist: false } };
  if (profile.providerId === 'mongodb') {
    const native = profile.native ?? {};
    return {
      ...profile,
      native: { ...native, auth: { ...native.auth, savePassword: false } },
      secrets
    };
  }
  return { ...profile, savePassword: false, secrets };
}

export interface SecretsFallback {
  mode(): Promise<FallbackMode | null>;
  /** Whether a typed password is stored: false in `ask` and `session`. */
  storesPasswords(): Promise<boolean>;
  storedPasswords(): number;
  /** Records the choice; `deleteStored` deletes the stored passwords on a switch to session. */
  choose(choice: FallbackChoice, deleteStored: boolean): Promise<{ deleted: number }>;
  /**
   * True once while the question is open: in `ask`, the first window to save a password asks it,
   * and another window saves for the session without asking. A choice or `releaseQuestion`
   * reopens it.
   */
  claimQuestion(): Promise<boolean>;
  /** The user closed the question without a choice: the next save asks again. */
  releaseQuestion(): void;
}

export function createSecretsFallback(deps: {
  getSecrets: SecretsProvider;
  kv: { get(key: string): string | null; set(key: string, value: string): void };
  sqlite: () => Database;
  /** Holds a deleted password for this run, where its engine reads it (the profile service). */
  hold: HoldPassword;
}): SecretsFallback {
  let asking = false;
  const mode = async () =>
    resolveFallbackMode(
      (await deps.getSecrets()).state,
      deps.kv.get(FALLBACK_KEY),
      hasStoredSecrets(deps.sqlite())
    );
  return {
    mode,
    storesPasswords: async () => {
      const current = await mode();
      return current === null || current === 'stored';
    },
    storedPasswords: () => countStoredPasswords(deps.sqlite()),
    choose: async (choice, deleteStored) => {
      const secrets = await deps.getSecrets();
      if (secrets.state !== 'legacy') {
        throw new Error('The choice applies only on a device with no credential store.');
      }
      // The row first: a delete that then fails leaves the choice made and the passwords kept.
      deps.kv.set(FALLBACK_KEY, choice);
      asking = false;
      const deleted =
        choice === 'session' && deleteStored ? deleteStoredPasswords(deps.sqlite(), secrets) : [];
      for (const password of deleted) deps.hold(password);
      return { deleted: deleted.length };
    },
    claimQuestion: async () => {
      if (asking || (await mode()) !== 'ask') return false;
      asking = true;
      return true;
    },
    releaseQuestion: () => {
      asking = false;
    }
  };
}

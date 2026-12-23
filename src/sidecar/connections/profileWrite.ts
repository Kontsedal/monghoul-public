/**
 * What a profile write compares. An identical normalized write gets no revision and no secret
 * rewrite.
 *
 * A save carries every secret it keeps, in plain text, and the codec seals each one afresh with a
 * new IV, so a column-by-column comparison would see every save as a change. These helpers put the
 * stored envelope back when it already holds the same value in this launch's format, and compare a
 * written value with a stored one the way SQLite and Drizzle hand them back.
 */
import type { SecretsContext } from '../platform/secrets/secrets';
import { ENCRYPTED_AUTH_FIELDS } from '../providers/profile/secretRules';
import { authAAD, sshPasswordAAD } from './profileSecretAAD';

/** What a profile write changed. */
export interface ProfileWrite {
  /** The `connections` columns (Drizzle names) whose stored value changed; empty: nothing written. */
  changedColumns: string[];
  /** The configuration revision after the write. */
  revision: number;
  /** Whether the write raised the revision. */
  bumped: boolean;
}

/**
 * `next` (sealed) with each secret field's stored envelope put back when the plain value this save
 * carries is the one that envelope holds. Returns `next` unchanged when nothing applies.
 */
export function keepUnchangedEnvelopes(
  next: Record<string, unknown> | null,
  stored: Record<string, unknown> | null,
  plain: Record<string, unknown> | null,
  secrets: SecretsContext,
  id: string
): Record<string, unknown> | null {
  if (!next || !stored || !plain) return next;
  let result = next;
  for (const field of ENCRYPTED_AUTH_FIELDS) {
    const sealed = next[field];
    const envelope = stored[field];
    const value = plain[field];
    if (typeof sealed !== 'string' || typeof envelope !== 'string' || typeof value !== 'string') {
      continue;
    }
    if (sealed === envelope) continue;
    if (secrets.keepsEnvelope(envelope, value, authAAD(field, id))) {
      if (result === next) result = { ...next };
      result[field] = envelope;
    }
  }
  return result;
}

/** The same rule for the SSH password in `ssh_config`. */
export function keepUnchangedSshEnvelope(
  next: Record<string, unknown> | null,
  stored: Record<string, unknown> | null,
  plainPassword: unknown,
  secrets: SecretsContext,
  id: string
): Record<string, unknown> | null {
  const sealed = next?.['password'];
  const envelope = stored?.['password'];
  if (typeof sealed !== 'string' || typeof envelope !== 'string') return next;
  if (typeof plainPassword !== 'string' || sealed === envelope) return next;
  if (!secrets.keepsEnvelope(envelope, plainPassword, sshPasswordAAD(id))) return next;
  return { ...next, password: envelope };
}

/** Object keys in a fixed order, so two equal JSON values compare equal. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])])
    );
  }
  return value;
}

/**
 * Whether a value the update would write equals the stored one. `undefined` is the absent value
 * Drizzle leaves out of a `set`, so it keeps what is stored; JSON columns compare by content.
 */
export function sameStoredValue(written: unknown, stored: unknown): boolean {
  if (written === undefined) return true;
  const a = written ?? null;
  const b = stored ?? null;
  if (a === b) return true;
  if (a === null || b === null) return false;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/**
 * The dialog grants. A path the user picked in a host file dialog
 * reaches the sidecar as an opaque grant: the host asks this store to issue one, and gives the
 * renderer the grant with the path. A route that takes a grant redeems it here.
 *
 * A grant has one purpose: `read` (an open dialog), `write` (a save dialog) or `directory` (a
 * directory dialog). The store is in memory, so a grant lives as long as this sidecar process. A
 * write grant is single use; a read or a directory grant may be redeemed again in the session,
 * because a retry reads the same file again.
 */
import { randomBytes } from 'node:crypto';

export const GRANT_PURPOSES = ['read', 'write', 'directory'] as const;
export type GrantPurpose = (typeof GRANT_PURPOSES)[number];

/** Why a redeem failed. The message holds no path and no grant. */
export class DialogGrantError extends Error {
  readonly reason: 'unknown' | 'purpose' | 'used';

  constructor(reason: 'unknown' | 'purpose' | 'used') {
    super(
      reason === 'unknown'
        ? 'The file grant is not known'
        : reason === 'purpose'
          ? 'The file grant is for another purpose'
          : 'The file grant was used'
    );
    this.reason = reason;
    this.name = 'DialogGrantError';
  }
}

interface Entry {
  path: string;
  purpose: GrantPurpose;
  used: boolean;
}

/** The grants one store keeps. A pick past this drops the oldest grant. */
export const MAX_GRANTS = 1000;

export class DialogGrants {
  private readonly entries = new Map<string, Entry>();
  private readonly limit: number;

  constructor(limit = MAX_GRANTS) {
    this.limit = limit;
  }

  /**
   * A new grant for `path`: 32 random bytes, base64url. When the store holds `limit` grants, it
   * drops the oldest one first, so a long session keeps a bounded store. A `Map` keeps the order
   * of insertion, so the first key is the oldest grant.
   */
  issue(path: string, purpose: GrantPurpose): string {
    const grant = randomBytes(32).toString('base64url');
    if (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(grant, { path, purpose, used: false });
    return grant;
  }

  /**
   * The path of `grant` for `purpose`. It throws `DialogGrantError` for an unknown grant, a grant
   * of another purpose, and a write grant redeemed before.
   */
  redeem(grant: string, purpose: GrantPurpose): string {
    const entry = this.entries.get(grant);
    if (!entry) throw new DialogGrantError('unknown');
    if (entry.purpose !== purpose) throw new DialogGrantError('purpose');
    if (entry.used) throw new DialogGrantError('used');
    if (purpose === 'write') entry.used = true;
    return entry.path;
  }
}

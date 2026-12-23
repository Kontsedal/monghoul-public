/**
 * The SSH host key a profile row stores.
 *
 * Only the user's trust writes a key. A save never takes one from its input: it keeps the stored
 * key while the SSH host and port stay, and drops it when either changes, because the key belongs
 * to the server and not to the profile. The one exception is a key the user trusted for the new
 * server in the same editor session, which the save stores. It is still a key the user trusted,
 * and a wrong one refuses the next connect. The trust and the forget write the key alone and keep
 * the configuration revision, so a stale editor's save cannot undo either.
 */
import type { OfferedHostKey, SSHHostKey } from '@shared/connectionTypes';
import { eq } from 'drizzle-orm';
import type { DrizzleDB } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';
import { ProfileNotFoundError } from '../providers/providerUnavailable';

type StoredSsh = Record<string, unknown> | null | undefined;

function sameServer(a: StoredSsh, b: { host?: unknown; port?: unknown } | null | undefined) {
  return Boolean(a && b && a['host'] === b.host && Number(a['port']) === Number(b.port));
}

/**
 * The key a write stores: the trusted key when it names this save's SSH server, else the stored
 * key when the SSH server stays, else none.
 */
export function nextHostKey(
  next: StoredSsh,
  stored: StoredSsh,
  trusted: OfferedHostKey | undefined
): SSHHostKey | undefined {
  if (!next) return undefined;
  if (trusted && sameServer(next, trusted)) {
    return { keyType: trusted.keyType, sha256: trusted.sha256 };
  }
  const kept = stored?.['hostKey'] as SSHHostKey | undefined;
  return kept && sameServer(next, stored) ? kept : undefined;
}

/** `ssh` with its host key replaced by `hostKey`, or with none. */
export function withHostKey(ssh: StoredSsh, hostKey: SSHHostKey | undefined): StoredSsh {
  if (!ssh) return ssh;
  const { hostKey: _input, ...rest } = ssh;
  return hostKey ? { ...rest, hostKey } : rest;
}

/** The trusted key names an SSH server the profile no longer uses. Names no value. */
export class HostKeyServerChangedError extends Error {
  constructor() {
    super('The SSH server of this connection changed. Connect again to check its key.');
    this.name = 'HostKeyServerChangedError';
  }
}

type Transaction = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

/**
 * Writes the trusted key, or removes the key when `trusted` is `null`, in one transaction. A
 * trust for a server the profile no longer uses throws `HostKeyServerChangedError` and writes
 * nothing: the dialog the user answered showed another server. Returns whether the row changed.
 */
export function writeHostKey(
  tx: Transaction,
  id: string,
  trusted: OfferedHostKey | null,
  assertRegistered: (row: { id: string; providerId: string }) => void
): boolean {
  const row = tx
    .select({
      id: schema.connections.id,
      providerId: schema.connections.providerId,
      sshConfig: schema.connections.sshConfig
    })
    .from(schema.connections)
    .where(eq(schema.connections.id, id))
    .get();
  if (!row) throw new ProfileNotFoundError(id);
  assertRegistered(row);
  const ssh = row.sshConfig as StoredSsh;
  if (trusted && !sameServer(ssh, trusted)) throw new HostKeyServerChangedError();
  if (!ssh) return false;
  const hostKey = trusted ? { keyType: trusted.keyType, sha256: trusted.sha256 } : undefined;
  const current = ssh['hostKey'] as SSHHostKey | undefined;
  if (current?.keyType === hostKey?.keyType && current?.sha256 === hostKey?.sha256) return false;
  tx.update(schema.connections)
    .set({ sshConfig: withHostKey(ssh, hostKey), updatedAt: new Date() })
    .where(eq(schema.connections.id, id))
    .run();
  return true;
}

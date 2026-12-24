/**
 * Closes a profile's live resources when its generation ends.
 *
 * A generation is a profile's ID and configuration revision. It ends when an edit raises the
 * revision, when the profile is deleted, and when the user disconnects it. Then its pooled client,
 * its monitoring client and their tunnels close, for both transports at once, and a connect still
 * in flight for it publishes nothing. The profile service calls this after its write, never inside
 * one, because closing a client waits on the network.
 */

import { logger, serializeError } from '../../platform/logger';
import type { AdminClients } from '../mongodb/client/adminClients';
import type { CatalogClients } from '../mongodb/client/catalogClients';
import type { ConnectionPool } from '../mongodb/client/connectionPool';
import type { MonitoringClientPool } from '../mongodb/client/monitoringClientPool';
import { changesMongoClient } from './profileRevision';
import { clearSessionPassword } from './sessionPasswords';

export type DisposeReason = 'edit' | 'delete' | 'disconnect';

/** The columns of the server identity: the endpoint, the SSH hop and the authentication identity. */
const IDENTITY_COLUMNS = ['uri', 'host', 'port', 'connectionMode', 'sshConfig', 'authConfig'];

const SERVER_IDENTITY = new Set(IDENTITY_COLUMNS);

/**
 * The columns whose change makes a typed session password obsolete: the server identity, and the
 * TLS settings of the channel the password crosses. A TLS edit can turn TLS off or allow invalid
 * certificates, and with PLAIN (LDAP) the password then goes to a server an impostor can be.
 * An edit of the timeout keeps the password the user typed.
 * The profile service forgets it in the edit's critical section.
 */
const SESSION_PASSWORD_COLUMNS = new Set([...IDENTITY_COLUMNS, 'sslConfig']);

/**
 * Whether an edit changed the server identity: the endpoint, the SSH hop or the authentication
 * identity. The catalog's listings then describe another server; a
 * timeout, result-cap or TLS edit keeps them.
 */
export function changesServerIdentity(changedColumns: readonly string[]): boolean {
  return changedColumns.some((column) => SERVER_IDENTITY.has(column));
}

/** Whether an edit makes a typed session password obsolete (`SESSION_PASSWORD_COLUMNS`). */
export function obsoletesSessionPassword(changedColumns: readonly string[]): boolean {
  return changedColumns.some((column) => SESSION_PASSWORD_COLUMNS.has(column));
}

/** What an edit wrote: its changed columns and the revision after it. */
interface EditedRevision {
  changedColumns: readonly string[];
  revision: number;
}

export interface ProfileResources {
  /**
   * Closes the profile's resources. For an edit, `edited` names what changed: a run policy edit
   * closes nothing, and the clients of the new revision stay.
   */
  dispose(connectionId: string, reason: DisposeReason, edited?: EditedRevision): Promise<void>;
}

export function createProfileResources(owners: {
  connectionPool: ConnectionPool;
  monitoringClientPool: MonitoringClientPool;
  /** The catalog client role; optional for tests that build none. */
  catalogClients?: CatalogClients;
  /** The admin client role; optional for tests that build none. */
  adminClients?: AdminClients;
  /** A delete: the schema store forgets the profile's entries. */
  forgetCatalog?: (connectionId: string) => void;
  /** The schema service stops the profile's background runs, and on a delete forgets its entries. */
  stopSchema?: (connectionId: string, reason: DisposeReason) => void;
  /** A delete forgets every cached Atlas token. */
  forgetAtlasTokens?: () => void;
  /** A delete forgets the profile's MONGODB-OIDC tokens; a disconnect keeps them. */
  forgetOidcSignIn?: (connectionId: string) => void;
  /**
   * Closes a PostgreSQL profile's generation: an edit's below its new revision, a delete's or a
   * disconnect's whole; optional for tests that build none.
   */
  closePostgresql?: (connectionId: string, below?: number) => Promise<void>;
  /** Closes a ClickHouse profile's generation by the same rule. */
  closeClickhouse?: (connectionId: string, below?: number) => Promise<void>;
  /** Closes a SQLite profile's generation by the same rule. */
  closeSqlite?: (connectionId: string, below?: number) => Promise<void>;
  /** Closes a Redis profile's generation by the same rule. */
  closeRedis?: (connectionId: string, below?: number) => Promise<void>;
}): ProfileResources {
  return {
    async dispose(connectionId, reason, edited) {
      const changed = edited?.changedColumns ?? [];
      // An edit's forget runs in the profile service's critical section, with the write, so a
      // close that waits on the network cannot undo a newer save's password.
      if (reason !== 'edit') clearSessionPassword(connectionId);
      if (reason === 'delete') {
        owners.forgetCatalog?.(connectionId);
        owners.forgetAtlasTokens?.();
        owners.forgetOidcSignIn?.(connectionId);
      }
      if (reason === 'edit' && !changesMongoClient(changed)) return;
      owners.stopSchema?.(connectionId, reason);
      // An edit closes only the clients older than its revision: a connect that read the new
      // revision before this ran keeps its client.
      const below = reason === 'edit' ? edited?.revision : undefined;
      // They close in parallel; one failing does not keep another open.
      const results = await Promise.allSettled([
        owners.connectionPool.close(connectionId, below),
        owners.monitoringClientPool.invalidate(connectionId, below),
        owners.catalogClients?.closeProfile(connectionId, below),
        owners.adminClients?.closeProfile(connectionId, below),
        owners.closePostgresql?.(connectionId, below),
        owners.closeClickhouse?.(connectionId, below),
        owners.closeSqlite?.(connectionId, below),
        owners.closeRedis?.(connectionId, below)
      ]);
      for (const result of results) {
        if (result.status === 'rejected') {
          logger.warn(
            { connectionId, reason, error: serializeError(result.reason) },
            'A profile resource did not close'
          );
        }
      }
    }
  };
}

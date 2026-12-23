/**
 * The `server_version_num` of a PostgreSQL profile's server, for the Explain menu: the
 * menu turns off an option the server does not have. The read is one `current_setting` on a
 * metadata client, in its read-only transaction, and its answer is kept by the profile and its
 * revision. A profile that needs its password typed connects nothing and answers null, as does a
 * server that does not answer: the menu then offers every option, and the run's version gate
 * refuses one the server lacks (`versionRefusal`).
 */

import { logger } from '../../../platform/logger';
import { PasswordRequiredError } from '../../profile/sessionPasswords';
import type { PostgresqlContexts, PostgresqlTarget } from './postgresqlContexts';

/** The longest the read may take: the menu does not wait for a slow server. */
const SERVER_VERSION_LIMIT_MS = 5_000;

export interface PostgresqlServerVersionsDeps {
  contexts: Pick<PostgresqlContexts, 'withMetadataClient'>;
  /** The saved profile's target; throws `PasswordRequiredError` when it needs its password. */
  targetOf(connectionId: string): Promise<PostgresqlTarget>;
}

export class PostgresqlServerVersions {
  readonly #deps: PostgresqlServerVersionsDeps;
  /** The version by profile and revision. */
  readonly #kept = new Map<string, number>();

  constructor(deps: PostgresqlServerVersionsDeps) {
    this.#deps = deps;
  }

  /** The server's version, or null. It throws only for the caller's stop. */
  async of(connectionId: string, database: string, signal?: AbortSignal): Promise<number | null> {
    let target: PostgresqlTarget;
    try {
      target = await this.#deps.targetOf(connectionId);
    } catch (error) {
      if (error instanceof PasswordRequiredError) return null;
      logger.info({ connectionId, err: error }, 'The PostgreSQL version was not read');
      return null;
    }
    const key = `${connectionId}\u0000${target.revision}`;
    const kept = this.#kept.get(key);
    if (kept !== undefined) return kept;
    try {
      const version = await this.#deps.contexts.withMetadataClient(
        target,
        database,
        signal,
        async (client) => {
          const { rows } = await client.query<{ version: string }>(
            "SELECT pg_catalog.current_setting('server_version_num') AS version"
          );
          return Number(rows[0]?.version);
        },
        { limitMs: SERVER_VERSION_LIMIT_MS }
      );
      if (!Number.isInteger(version) || version <= 0) return null;
      this.#kept.set(key, version);
      return version;
    } catch (error) {
      signal?.throwIfAborted();
      logger.info({ connectionId, err: error }, 'The PostgreSQL version was not read');
      return null;
    }
  }
}

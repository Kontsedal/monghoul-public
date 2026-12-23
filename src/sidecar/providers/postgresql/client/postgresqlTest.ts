/**
 * Test Connection for a PostgreSQL profile. The test is disposable: its own tunnel and its own client, both closed
 * before it answers, and no context of the profile's generations. It writes no profile row and
 * keeps no secret; the route records its log row. An abort of the caller's operation ends
 * the tunnel's handshake and the connect.
 */
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import { type AttemptSteps, NO_STEPS } from '../../../operations/connectionAttempts';
import type { SSHTunnel, TunnelInfo } from '../../../platform/sshTunnelService';
import { connectClient, destroySocket } from './postgresqlConnect';
import { clientConfigOf, type PostgresqlTarget, sshConfigOf } from './postgresqlContexts';
import { postgresHostOf } from './postgresqlTls';

/** What a successful test shows: no endpoint and no secret. */
export interface PostgresqlTestResponse {
  providerId: typeof POSTGRESQL_PROVIDER_ID;
  serverVersion: string;
  connectionTimeMs: number;
  database: string;
  username: string;
}

/**
 * Connects once with the target's settings, reads the server's identity, and closes. `steps`
 * brackets the tunnel, the connect and the identity query for the test's log row.
 */
export async function testPostgresql(
  target: PostgresqlTarget,
  tunnels: SSHTunnel,
  signal: AbortSignal,
  steps: AttemptSteps = NO_STEPS
): Promise<PostgresqlTestResponse> {
  const started = performance.now();
  let tunnel: TunnelInfo | null = null;
  const ssh = sshConfigOf(target);
  try {
    if (ssh) {
      tunnel = await steps(
        'tunnel',
        () =>
          tunnels.createTunnel(ssh, postgresHostOf(target.config.host), target.config.port, signal),
        { transport: 'ssh' }
      );
    }
    const config = await clientConfigOf(target, tunnel, target.config.database);
    const client = await steps('connect', () => connectClient(config, signal), {
      transport: target.config.tls.mode === 'disable' ? 'direct' : 'tls'
    });
    // A Cancel during the identity query ends it too.
    const onAbort = () => destroySocket(client);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const { rows } = await steps('identity', () =>
        client.query<{
          server_version: string;
          database: string;
          username: string;
        }>(
          // Schema-qualified, so no function on the role's search_path runs.
          "SELECT pg_catalog.current_setting('server_version') AS server_version, pg_catalog.current_database() AS database, current_user AS username"
        )
      );
      signal.throwIfAborted();
      const row = rows[0];
      if (!row) throw new Error('The server answered no identity.');
      return {
        providerId: POSTGRESQL_PROVIDER_ID,
        serverVersion: row.server_version,
        connectionTimeMs: Math.round(performance.now() - started),
        database: row.database,
        username: row.username
      };
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    } finally {
      signal.removeEventListener('abort', onAbort);
      await client.end().catch(() => {});
    }
  } finally {
    await tunnel?.close().catch(() => {});
  }
}

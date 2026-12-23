/**
 * Test Connection for a ClickHouse profile. The test is disposable: its
 * own tunnel and one request, both closed before it answers, and no generation of the profile. It
 * writes no profile row and keeps no secret; the route records its log row. It sends no setting,
 * so a user with `readonly = 1` tests too. An abort of the caller's operation ends the tunnel's handshake and the request.
 */
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { sshOf } from '@shared/providers/sql/sqlProfile';
import { type AttemptSteps, NO_STEPS } from '../../../operations/connectionAttempts';
import type { SSHTunnel, TunnelInfo } from '../../../platform/sshTunnelService';
import {
  type ClickhouseTarget,
  clickhouseCaPemOf,
  clickhouseEndpointOf,
  clickhouseHostOf,
  openClickhouseTunnel
} from './clickhouseContexts';
import { CLICKHOUSE_CODES, ClickhouseServerError } from './clickhouseErrors';
import { ClickhouseTransportError, sendChecked } from './clickhouseHttp';
import { readRows } from './clickhouseRows';

/** What a successful test shows: no endpoint and no secret. */
export interface ClickhouseTestResponse {
  providerId: typeof CLICKHOUSE_PROVIDER_ID;
  serverVersion: string;
  connectionTimeMs: number;
  database: string;
  username: string;
  /** The server's time zone: a `DateTime` with no zone of its own shows in it. */
  timezone: string;
}

/** The identity query of the test. */
const TEST_QUERY =
  'SELECT version(), currentUser(), timezone() FORMAT JSONCompactEachRowWithNamesAndTypes';

/**
 * The reason a test or a connect failed, in the user's words: a refused password, a
 * refused certificate, an unreachable host or a late answer. Any other error keeps its text.
 */
export function clickhouseConnectError(error: unknown, target: ClickhouseTarget): Error {
  const where = `${clickhouseHostOf(target.config.host)}:${target.config.port}`;
  if (error instanceof ClickhouseServerError) {
    if (error.code === CLICKHOUSE_CODES.AUTHENTICATION_FAILED) {
      return new Error(
        `The server refused the user name or the password (code ${error.code}): ${error.message}`
      );
    }
    return error;
  }
  if (error instanceof ClickhouseTransportError) {
    if (error.reason === 'network') {
      return new Error(`Cannot reach the ClickHouse server at ${where}: ${error.message}`);
    }
    if (error.reason === 'timeout') {
      return new Error(`The ClickHouse server at ${where} did not answer in time.`);
    }
    return error;
  }
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Sends the identity query once with the target's settings, reads it, and closes. `steps`
 * brackets the tunnel and the one request, which is the whole connect over HTTP.
 */
export async function testClickhouse(
  target: ClickhouseTarget,
  tunnels: SSHTunnel,
  signal: AbortSignal,
  steps: AttemptSteps = NO_STEPS
): Promise<ClickhouseTestResponse> {
  const started = performance.now();
  let tunnel: TunnelInfo | null = null;
  try {
    // An SSH failure and a host-key refusal keep their own error: the route keeps its cause.
    tunnel = sshOf(target.config)
      ? await steps('tunnel', () => openClickhouseTunnel(tunnels, target, signal), {
          transport: 'ssh'
        })
      : null;
    const endpoint = clickhouseEndpointOf(target, tunnel, await clickhouseCaPemOf(target.config));
    const values: string[] = [];
    try {
      await steps(
        'connect',
        async () => {
          const answer = await sendChecked(endpoint, {
            query: TEST_QUERY,
            database: target.config.database,
            signal
          });
          for await (const item of readRows(answer.body, answer.exceptionTag)) {
            if (item.kind !== 'row') continue;
            for (const token of item.tokens) values.push(token.t === 'text' ? token.text : '');
          }
        },
        { transport: endpoint.protocol === 'https' ? 'tls' : 'direct' }
      );
    } catch (error) {
      throw signal.aborted ? signal.reason : clickhouseConnectError(error, target);
    }
    const [serverVersion, username, timezone] = values;
    if (serverVersion === undefined || username === undefined || timezone === undefined) {
      throw new Error('The server answered no identity.');
    }
    return {
      providerId: CLICKHOUSE_PROVIDER_ID,
      serverVersion,
      connectionTimeMs: Math.round(performance.now() - started),
      database: target.config.database,
      username,
      timezone
    };
  } finally {
    await tunnel?.close().catch(() => {});
  }
}

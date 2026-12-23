/**
 * ClickHouse's part of the SQL connection form: its TLS modes, defaults and limits for the SQL
 * form's rules (`../sql/sqlForm.draft.ts`), and the Paste URL parser. TLS is off for a loopback
 * host and the
 * system CAs for any other while the user has not chosen a mode; the port follows TLS (8123,
 * 8443) until the user types one; a CA file needs the Verify with a CA file mode, which needs one.
 */
import type { ClickhouseTlsMode } from '@shared/providers/clickhouse/clickhouseConfig';
import {
  CH_CONNECT_TIMEOUT_MS,
  CH_DEFAULT_DATABASE,
  CH_DEFAULT_USER,
  CH_PORT,
  CH_QUERY_TIMEOUT_MS
} from '@shared/providers/clickhouse/clickhouseLimits';
import {
  defaultClickhousePort,
  parseClickhouseUrl
} from '@shared/providers/clickhouse/clickhouseUrl';
import { isLoopbackHost } from '@shared/providers/postgresql/postgresqlConfig';
import type { SqlFormEngine, SqlUrlFields } from '../sql/sqlForm.draft';

/** The TLS mode a new ClickHouse profile starts with: off for a loopback host. */
export function defaultClickhouseTlsMode(host: string): ClickhouseTlsMode {
  return isLoopbackHost(host) ? 'disable' : 'verify-system';
}

export const CLICKHOUSE_FORM: SqlFormEngine = {
  providerId: 'clickhouse',
  displayName: 'ClickHouse',
  defaults: {
    database: CH_DEFAULT_DATABASE,
    username: CH_DEFAULT_USER,
    connectTimeoutMs: CH_CONNECT_TIMEOUT_MS.default,
    queryTimeoutMs: CH_QUERY_TIMEOUT_MS.default
  },
  limits: {
    port: CH_PORT,
    connectTimeoutMs: CH_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: CH_QUERY_TIMEOUT_MS
  },
  tlsDefault: defaultClickhouseTlsMode,
  portFor: (mode) => defaultClickhousePort(mode as ClickhouseTlsMode),
  portFollowsTls: true,
  caMode: 'verify-ca',
  caModeNeedsFile: true,
  caModeError: 'A CA file needs the Verify with a CA file mode. Choose it, or remove the CA file.',
  urlWithoutTls: 'keep'
};

/** A pasted ClickHouse URL as the form's fields, or the parser's error. */
export function parseClickhouseFormUrl(
  input: string
): { ok: true; fields: SqlUrlFields; notes: string[] } | { ok: false; error: string } {
  const result = parseClickhouseUrl(input);
  return result.ok ? { ok: true, fields: result.fields, notes: [] } : result;
}

/** The URL the form shows after Apply: no password, the port only when the URL named one. */
export function clickhouseUrlSummary(fields: SqlUrlFields): string {
  const scheme =
    fields.tlsMode === undefined ? 'clickhouse' : fields.tlsMode === 'disable' ? 'http' : 'https';
  const user = fields.username === undefined ? '' : `${encodeURIComponent(fields.username)}@`;
  const host = fields.host.includes(':') ? `[${fields.host}]` : fields.host;
  const port = fields.port === undefined ? '' : `:${fields.port}`;
  const database = fields.database === undefined ? '' : `/${encodeURIComponent(fields.database)}`;
  return `${scheme}://${user}${host}${port}${database}`;
}

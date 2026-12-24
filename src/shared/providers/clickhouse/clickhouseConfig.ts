/**
 * The safe ClickHouse profile configuration that `connections.provider_config` holds.
 * It holds no secret: the password and
 * the SSH password stay in the envelopes of `auth_config` and `ssh_config`, as PostgreSQL's do. The
 * strict schema is `clickhouseConfigSchema` (`sidecar/providers/clickhouse/clickhouseConfigSchema.ts`).
 *
 * TLS: `disable` (HTTP), `verify-system` (HTTPS with the system CAs) or `verify-ca` (HTTPS with a
 * CA file). Every HTTPS mode checks the saved host against the certificate.
 */
import type { SSHHostKey } from '../../connectionTypes';

/** The version this build writes into `connections.provider_config_version`. */
export const CLICKHOUSE_CONFIG_VERSION = 1;

export type ClickhouseTlsMode = 'disable' | 'verify-system' | 'verify-ca';

export interface ClickhouseConfig {
  version: typeof CLICKHOUSE_CONFIG_VERSION;
  host: string;
  port: number;
  /** The profile's default database: a draft's target until the user picks another. */
  database: string;
  username: string;
  /** `caPath` only with `verify-ca`. */
  tls: { mode: ClickhouseTlsMode; caPath?: string };
  ssh?: {
    host: string;
    port: number;
    username: string;
    authMethod: 'password' | 'privateKey';
    privateKeyPath?: string;
    /** Recorded only after the user trusts it. */
    hostKey?: SSHHostKey;
  };
  connectTimeoutMs: number;
  queryTimeoutMs: number;
  resultCap: number;
  /** A read-only profile sends `readonly = 2` on every request; never raises the grants. */
  accessMode: 'read-only' | 'read-write';
  /**
   * Run a tab opened from the tree or a saved query once when it opens. Absent is on; only
   * an explicit off is stored. Only a read runs on open.
   */
  autoRunOnOpen?: boolean;
  /**
   * The old switch for the enum values in strings. The values are always offered, nothing writes
   * this, and it stays only so a stored profile still loads.
   */
  enumValuesInStrings?: boolean;
}

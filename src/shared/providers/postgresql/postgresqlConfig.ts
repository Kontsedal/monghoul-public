/**
 * The safe PostgreSQL profile configuration that `connections.provider_config` holds. It holds
 * no secret: the database and SSH passwords stay in the existing envelopes of `auth_config` and
 * `ssh_config`. The strict schema is `postgresqlConfigSchema`
 * (`sidecar/providers/postgresql/contract/postgresqlConfigSchema.ts`).
 */
import type { SSHHostKey } from '../../connectionTypes';

/** The version this build writes into `connections.provider_config_version`. */
export const POSTGRESQL_CONFIG_VERSION = 1;

export type PostgresqlTlsMode = 'disable' | 'verify-full' | 'require';

export interface PostgresqlConfig {
  version: typeof POSTGRESQL_CONFIG_VERSION;
  host: string;
  port: number;
  database: string;
  username: string;
  /** `caPath` only with `verify-full`: a CA means verify-full. */
  tls: { mode: PostgresqlTlsMode; caPath?: string };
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
  /** Never raises the database's own grants. */
  accessMode: 'read-only' | 'read-write';
  /**
   * Run a tab opened from the tree or a saved query once when it opens. Absent is on; only
   * an explicit off is stored. Only a read runs on open.
   */
  autoRunOnOpen?: boolean;
  /**
   * Stage each grid edit in a draft that Apply writes. Absent is on; only an explicit off is
   * stored. Off: one edit is written when the user saves it, through the same checks.
   */
  stageEdits?: boolean;
  /**
   * Unused. The enum values in strings are always offered and nothing writes this. It stays so a
   * stored profile still loads.
   */
  enumValuesInStrings?: boolean;
}

/**
 * True for a host that names this machine: `localhost`, an address in 127.0.0.0/8, or `::1`,
 * with or without brackets. A name that only resolves to a loopback address is not one.
 */
export function isLoopbackHost(host: string): boolean {
  const name = host.trim().toLowerCase();
  if (name === 'localhost' || name === '::1' || name === '[::1]') return true;
  const octets = name.split('.');
  return (
    octets.length === 4 &&
    octets[0] === '127' &&
    // Plain decimal only: `127.0.0.01` is not an address every resolver reads the same way.
    octets.every((octet) => /^(0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255)
  );
}

/** The TLS mode a new profile starts with: `disable` for a loopback host, else `verify-full`. */
export function defaultTlsMode(host: string): PostgresqlTlsMode {
  return isLoopbackHost(host) ? 'disable' : 'verify-full';
}

/**
 * The safe Redis profile configuration that `connections.provider_config` holds.
 * It holds no secret: the
 * password and the SSH password stay in the envelopes of `auth_config` and `ssh_config`, as a SQL
 * engine's do. The strict schema is `redisConfigSchema`
 * (`sidecar/providers/redis/redisConfigSchema.ts`).
 *
 * TLS: `disable`, `verify-system` (the system CAs) or `verify-ca` (a CA file). The TLS files are
 * paths, which the sidecar reads at connect; their text never reaches a log or a reply.
 */
import type { SSHHostKey } from '../../connectionTypes';
import type { RD_KEY_SEPARATORS } from './redisLimits';

/** The version this build writes into `connections.provider_config_version`. */
export const REDIS_CONFIG_VERSION = 1;

export type RedisTlsMode = 'disable' | 'verify-system' | 'verify-ca';

/** The separator the grouped key list splits on; `''` is none. */
export type RedisKeySeparator = (typeof RD_KEY_SEPARATORS)[number];

/**
 * The TLS settings. `disable` has no other field. `caPath` only with `verify-ca`, and always with
 * it. `clientCertPath` and `clientKeyPath` both or neither, for mutual TLS. `skipHostCheck`
 * skips the host name check only, and the chain stays verified against the CA.
 */
export interface RedisTls {
  mode: RedisTlsMode;
  caPath?: string;
  clientCertPath?: string;
  clientKeyPath?: string;
  skipHostCheck?: boolean;
}

/**
 * The TLS settings by meaning, in one key order: an absent `skipHostCheck` and `false` are the
 * same. The profile's client key and the pool's generation key compare this.
 */
export function redisTlsKey(
  tls: RedisTls
): Required<Pick<RedisTls, 'mode' | 'skipHostCheck'>> &
  Pick<RedisTls, 'caPath' | 'clientCertPath' | 'clientKeyPath'> {
  return {
    mode: tls.mode,
    caPath: tls.caPath,
    clientCertPath: tls.clientCertPath,
    clientKeyPath: tls.clientKeyPath,
    skipHostCheck: tls.skipHostCheck === true
  };
}

export interface RedisConfig {
  version: typeof REDIS_CONFIG_VERSION;
  host: string;
  port: number;
  /** The database index a new tab reads, 0 to 65,535. */
  database: number;
  /** `''` means the server's `default` user. */
  username: string;
  tls: RedisTls;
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
  /** The command time limit (`CommandRunProfile` reads this name, as the SQL configs use it). */
  queryTimeoutMs: number;
  /** Redis has no read-only session on a primary, so the app refuses writes. */
  accessMode: 'read-only' | 'read-write';
  keySeparator: RedisKeySeparator;
  /** The `COUNT` of one `SCAN` call. */
  scanCount: number;
  /** The database list shows only the databases with keys, or all of them. */
  databaseFilter: 'with-keys' | 'all';
  /**
   * Stage each edit of a key's value in a draft that Apply writes. Absent is on; only an explicit
   * off is stored. Off: one edit is written when the user saves it, through the same checks.
   */
  stageEdits?: boolean;
}

/**
 * The strict schema of a Redis profile's safe configuration, as `clickhouseConfigSchema` is ClickHouse's. A CA file
 * only with `verify-ca`, and always with it. A client certificate and a client key both or
 * neither. The user may be empty, which means the server's `default` user. The host is no URL.
 */
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import {
  RD_CONNECT_TIMEOUT_MS,
  RD_DATABASE,
  RD_KEY_SEPARATORS,
  RD_PORT,
  RD_QUERY_TIMEOUT_MS,
  RD_SCAN_COUNT
} from '@shared/providers/redis/redisLimits';
import z from 'zod';
import { host, sshSchema, text } from '../profile/sshConfigSchema';

const inRange = (range: { min: number; max: number }) =>
  z.number().int().min(range.min).max(range.max);

/** The fields of mutual TLS and of the host name check, with any TLS mode but `disable`. */
const verifyFields = {
  clientCertPath: text().optional(),
  clientKeyPath: text().optional(),
  skipHostCheck: z.boolean().optional()
};

const tlsSchema = z
  .discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('disable') }),
    z.strictObject({ mode: z.literal('verify-system'), ...verifyFields }),
    z.strictObject({ mode: z.literal('verify-ca'), caPath: text(), ...verifyFields })
  ])
  .refine(
    (tls) =>
      tls.mode === 'disable' ||
      (tls.clientCertPath === undefined) === (tls.clientKeyPath === undefined),
    'a client certificate and a client key go together'
  );

/** A user name: empty for the `default` user, else with no blank or NUL character. */
const username = z
  .string()
  .refine(
    (value) => !/\s/.test(value) && !value.includes('\u0000'),
    'must not contain a blank or a NUL character'
  );

/**
 * A host: a name or an address, never a URL. A pasted `redis://:password@host` would store its
 * password in plain text and show it in a connect error: Paste URL takes a URL.
 */
const redisHost = () =>
  host().refine(
    (value) => !/:\/\/|[@/\s]/.test(value),
    'must be a host name or an address, not a URL'
  );

export const redisConfigSchema: z.ZodType<RedisConfig> = z.strictObject({
  version: z.literal(1),
  host: redisHost(),
  port: inRange(RD_PORT),
  database: inRange(RD_DATABASE),
  username,
  tls: tlsSchema,
  ssh: sshSchema.optional(),
  connectTimeoutMs: inRange(RD_CONNECT_TIMEOUT_MS),
  queryTimeoutMs: inRange(RD_QUERY_TIMEOUT_MS),
  accessMode: z.enum(['read-only', 'read-write']),
  keySeparator: z.enum(RD_KEY_SEPARATORS),
  scanCount: inRange(RD_SCAN_COUNT),
  databaseFilter: z.enum(['with-keys', 'all']),
  // Stage the value's edits (absent is on; only an explicit off is stored).
  stageEdits: z.boolean().optional()
});

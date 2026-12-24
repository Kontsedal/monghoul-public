import { describe, expect, it } from 'bun:test';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import { redisConfigSchema } from '@sidecar/providers/redis/redisConfigSchema';

/**
 * The strict schema of a Redis profile's config: the TLS shapes, each range's edges, the
 * separators, and no secret, NUL or unknown field.
 */

const CONFIG: RedisConfig = {
  version: 1,
  host: 'cache.example.com',
  port: 6379,
  database: 0,
  username: '',
  tls: { mode: 'disable' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  accessMode: 'read-write',
  keySeparator: ':',
  scanCount: 500,
  databaseFilter: 'with-keys'
};

/** Whether the schema takes the config with these fields replaced. */
function takes(over: Record<string, unknown>): boolean {
  return redisConfigSchema.safeParse({ ...CONFIG, ...over }).success;
}

describe('redisConfigSchema', () => {
  it('takes a profile with an empty user, which means the default user', () => {
    expect(redisConfigSchema.parse(CONFIG)).toEqual(CONFIG);
    expect(takes({ username: 'monghoul_reader' })).toBe(true);
  });

  it('takes a CA file only with verify-ca, and always with it', () => {
    expect(takes({ tls: { mode: 'verify-ca', caPath: 'C:/ca.pem' } })).toBe(true);
    expect(takes({ tls: { mode: 'verify-system' } })).toBe(true);
    for (const tls of [
      { mode: 'verify-ca' },
      { mode: 'verify-ca', caPath: '' },
      { mode: 'verify-system', caPath: 'C:/ca.pem' },
      { mode: 'disable', caPath: 'C:/ca.pem' },
      { mode: 'require' }
    ]) {
      expect({ tls, ok: takes({ tls }) }).toEqual({ tls, ok: false });
    }
  });

  it('takes a client certificate and a client key together, and never with TLS off', () => {
    const files = { clientCertPath: 'C:/client.crt', clientKeyPath: 'C:/client.key' };
    expect(takes({ tls: { mode: 'verify-system', ...files } })).toBe(true);
    expect(takes({ tls: { mode: 'verify-ca', caPath: 'C:/ca.pem', ...files } })).toBe(true);
    for (const tls of [
      { mode: 'verify-system', clientCertPath: 'C:/client.crt' },
      { mode: 'verify-ca', caPath: 'C:/ca.pem', clientKeyPath: 'C:/client.key' },
      { mode: 'disable', ...files }
    ]) {
      expect({ tls, ok: takes({ tls }) }).toEqual({ tls, ok: false });
    }
  });

  it('takes the host name check switch with TLS on only', () => {
    expect(takes({ tls: { mode: 'verify-system', skipHostCheck: true } })).toBe(true);
    expect(takes({ tls: { mode: 'disable', skipHostCheck: true } })).toBe(false);
  });

  it('takes each range at its edges and refuses one past them', () => {
    const edges: [string, number, number][] = [
      ['port', 1, 65_535],
      ['database', 0, 65_535],
      ['connectTimeoutMs', 1_000, 120_000],
      ['queryTimeoutMs', 1_000, 600_000],
      ['scanCount', 100, 5_000]
    ];
    for (const [field, min, max] of edges) {
      const at = [min, max].map((value) => takes({ [field]: value }));
      const past = [min - 1, max + 1, min + 0.5].map((value) => takes({ [field]: value }));
      expect({ field, at, past }).toEqual({ field, at: [true, true], past: [false, false, false] });
    }
  });

  it('takes the listed separators and none, and refuses any other', () => {
    for (const keySeparator of [':', '/', '.', '|', '_', '#', '']) {
      expect({ keySeparator, ok: takes({ keySeparator }) }).toEqual({ keySeparator, ok: true });
    }
    for (const keySeparator of ['::', '-', ' ', ';']) {
      expect({ keySeparator, ok: takes({ keySeparator }) }).toEqual({ keySeparator, ok: false });
    }
  });

  it('refuses an unknown field, a password, a NUL, a padded-empty host and a bad enum', () => {
    for (const over of [
      { password: 'secret' },
      { resultCap: 1000 },
      { host: 'a\u0000b' },
      { username: 'a\u0000b' },
      { host: '   ' },
      { accessMode: 'write-only' },
      { databaseFilter: 'none' },
      { version: 2 }
    ]) {
      expect({ over, ok: takes(over) }).toEqual({ over, ok: false });
    }
  });

  it('refuses a URL or a password in the host, and a blank in the user', () => {
    for (const over of [
      { host: 'redis://:Sup3rSecret@cache.example.com' },
      { host: 'user@cache.example.com' },
      { host: 'cache.example.com/3' },
      { host: 'cache example.com' },
      { username: '   ' },
      { username: 'app user' }
    ]) {
      expect({ over, ok: takes(over) }).toEqual({ over, ok: false });
    }
    expect(takes({ host: '[::1]' })).toBe(true);
    expect(takes({ host: '10.0.0.5' })).toBe(true);
  });

  it('trims the host and takes the SSH shape of the SQL engines', () => {
    expect(redisConfigSchema.parse({ ...CONFIG, host: ' cache.example.com ' }).host).toBe(
      'cache.example.com'
    );
    const ssh = { host: 'jump.example', port: 22, username: 'jumper', authMethod: 'password' };
    expect(takes({ ssh })).toBe(true);
    expect(takes({ ssh: { ...ssh, authMethod: 'privateKey' } })).toBe(false);
  });
});

import { describe, expect, it } from 'bun:test';
import {
  defaultTlsMode,
  isLoopbackHost,
  type PostgresqlConfig
} from '@shared/providers/postgresql/postgresqlConfig';
import {
  PG_CONNECT_TIMEOUT_MS,
  PG_PORT,
  PG_QUERY_TIMEOUT_MS
} from '@shared/providers/postgresql/postgresqlLimits';
import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import { postgresqlConfigSchema } from '@sidecar/providers/postgresql/contract/postgresqlConfigSchema';

/** The PostgreSQL profile config schema and its field validation. */

const VALID: PostgresqlConfig = {
  version: 1,
  host: 'db.example.com',
  port: 5432,
  database: 'Shop DB',
  username: 'App_User',
  tls: { mode: 'verify-full', caPath: 'C:/certs/ca.pem' },
  ssh: {
    host: 'bastion.example.com',
    port: 22,
    username: 'ops',
    authMethod: 'privateKey',
    privateKeyPath: '/home/ops/.ssh/id_ed25519',
    hostKey: { keyType: 'ssh-ed25519', sha256: `SHA256:${'A'.repeat(43)}` }
  },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  resultCap: 1_000,
  accessMode: 'read-write'
};

const parse = (value: unknown) => postgresqlConfigSchema.safeParse(value);
const refused = (patch: Record<string, unknown>) => !parse({ ...VALID, ...patch }).success;

describe('the PostgreSQL profile config schema', () => {
  it('takes a whole config and keeps each name as it was spelled', () => {
    expect(parse(VALID)).toEqual({ success: true, data: VALID });
    const minimal = { ...VALID, tls: { mode: 'disable' }, ssh: undefined };
    delete (minimal as Record<string, unknown>)['ssh'];
    expect(parse(minimal).success).toBe(true);
  });

  it('trims the host and nothing else', () => {
    const result = parse({
      ...VALID,
      host: '  db.example.com\t',
      database: ' x ',
      username: ' u '
    });
    expect(result.success).toBe(true);
    expect(result.data?.host).toBe('db.example.com');
    expect(result.data?.database).toBe(' x ');
    expect(result.data?.username).toBe(' u ');
  });

  it('refuses an empty host, database or user and a NUL in any of them', () => {
    for (const field of ['host', 'database', 'username']) {
      expect(refused({ [field]: '' })).toBe(true);
      expect(refused({ [field]: 'a\u0000b' })).toBe(true);
    }
    expect(refused({ host: '   ' })).toBe(true);
  });

  it('takes the ports, timeouts and caps at their limits and refuses one step outside', () => {
    const ranges = [
      ['port', PG_PORT],
      ['connectTimeoutMs', PG_CONNECT_TIMEOUT_MS],
      ['queryTimeoutMs', PG_QUERY_TIMEOUT_MS],
      ['resultCap', SQL_RESULT_CAP]
    ] as const;
    for (const [field, range] of ranges) {
      expect(refused({ [field]: range.min })).toBe(false);
      expect(refused({ [field]: range.max })).toBe(false);
      expect(refused({ [field]: range.min - 1 })).toBe(true);
      expect(refused({ [field]: range.max + 1 })).toBe(true);
      expect(refused({ [field]: range.min + 0.5 })).toBe(true);
    }
    expect([PG_PORT.default, PG_CONNECT_TIMEOUT_MS.default, PG_QUERY_TIMEOUT_MS.default]).toEqual([
      5432, 10_000, 30_000
    ]);
    expect([SQL_RESULT_CAP.default, SQL_RESULT_CAP.max]).toEqual([1_000, 10_000]);
  });

  it('takes a CA with verify-full only', () => {
    expect(refused({ tls: { mode: 'verify-full' } })).toBe(false);
    expect(refused({ tls: { mode: 'require' } })).toBe(false);
    expect(refused({ tls: { mode: 'require', caPath: 'ca.pem' } })).toBe(true);
    expect(refused({ tls: { mode: 'disable', caPath: 'ca.pem' } })).toBe(true);
    expect(refused({ tls: { mode: 'verify-full', caPath: '' } })).toBe(true);
    expect(refused({ tls: { mode: 'prefer' } })).toBe(true);
  });

  it('refuses an empty value or a NUL in each SSH text field and in the CA path', () => {
    const ssh = VALID.ssh as NonNullable<PostgresqlConfig['ssh']>;
    for (const field of ['host', 'username', 'privateKeyPath']) {
      expect({ field, refused: refused({ ssh: { ...ssh, [field]: '' } }) }).toEqual({
        field,
        refused: true
      });
      expect({ field, refused: refused({ ssh: { ...ssh, [field]: 'a\u0000b' } }) }).toEqual({
        field,
        refused: true
      });
    }
    expect(refused({ tls: { mode: 'verify-full', caPath: 'ca\u0000.pem' } })).toBe(true);
    const hostKey = ssh.hostKey as NonNullable<typeof ssh.hostKey>;
    for (const keyType of ['', 'ssh\u0000ed25519']) {
      expect(refused({ ssh: { ...ssh, hostKey: { ...hostKey, keyType } } })).toBe(true);
    }
  });

  it('trims the SSH host as it trims the database host, with either auth method', () => {
    const ssh = VALID.ssh as NonNullable<PostgresqlConfig['ssh']>;
    const { privateKeyPath: _path, ...withoutPath } = ssh;
    for (const method of [ssh, { ...withoutPath, authMethod: 'password' as const }]) {
      const result = parse({
        ...VALID,
        ssh: { ...method, host: ' bastion.example.com ', username: ' ops ' }
      });
      expect(result.data?.ssh?.host).toBe('bastion.example.com');
      expect(result.data?.ssh?.username).toBe(' ops ');
      expect(refused({ ssh: { ...method, host: '  ' } })).toBe(true);
    }
  });

  it('takes a key path with the private key method only, and needs it there', () => {
    const ssh = VALID.ssh as NonNullable<PostgresqlConfig['ssh']>;
    const { privateKeyPath: _path, ...withoutPath } = ssh;
    expect(refused({ ssh: withoutPath })).toBe(true);
    expect(refused({ ssh: { ...withoutPath, authMethod: 'password' } })).toBe(false);
    expect(refused({ ssh: { ...ssh, authMethod: 'password' } })).toBe(true);
    expect(refused({ ssh: { ...ssh, port: 0 } })).toBe(true);
    expect(refused({ ssh: { ...ssh, hostKey: { keyType: 'ssh-ed25519', sha256: 'abc' } } })).toBe(
      true
    );
  });

  it('refuses an unknown key, another version and a missing field', () => {
    expect(refused({ password: 'secret' })).toBe(true);
    expect(refused({ version: 2 })).toBe(true);
    expect(refused({ accessMode: 'admin' })).toBe(true);
    const { resultCap: _cap, ...withoutCap } = VALID;
    expect(parse(withoutCap).success).toBe(false);
  });
});

describe('the TLS default by host', () => {
  it('is disable for a loopback host and verify-full for any other', () => {
    for (const host of [
      'localhost',
      'LOCALHOST',
      ' localhost ',
      '127.0.0.1',
      '127.255.1.9',
      '::1',
      '[::1]'
    ]) {
      expect({ host, loopback: isLoopbackHost(host), mode: defaultTlsMode(host) }).toEqual({
        host,
        loopback: true,
        mode: 'disable'
      });
    }
    for (const host of [
      'db.example.com',
      '128.0.0.1',
      '127.0.0.256',
      '127.0.0.01',
      '127.0.0',
      '127.0.0.1.5',
      'localhost.example.com',
      '::2',
      '10.0.0.1',
      ''
    ]) {
      expect({ host, loopback: isLoopbackHost(host), mode: defaultTlsMode(host) }).toEqual({
        host,
        loopback: false,
        mode: 'verify-full'
      });
    }
  });
});

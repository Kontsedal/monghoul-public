import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { TunnelInfo } from '@sidecar/platform/sshTunnelService';
import {
  ENCRYPTED_KEY_TEXT,
  type RedisTarget,
  redisEndpointOf,
  redisHostOf,
  redisSshConfigOf,
  redisTlsFilesOf
} from '@sidecar/providers/redis/client/redisEndpoint';
import { rejection } from '@tests/helpers/rejection';

/**
 * The endpoint of a Redis profile: the host with no IPv6 brackets, the tunnel's local address with
 * the saved host as the TLS name, an empty user and password as none, the TLS files by path with
 * an error that names only the path, and an encrypted client key refused.
 */

const dir = mkdtempSync(join(tmpdir(), 'redis-endpoint-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A file in the test folder with this text; its path. */
function file(name: string, text: string): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

const CONFIG: RedisConfig = {
  version: 1,
  host: 'cache.example',
  port: 6380,
  database: 0,
  username: 'app',
  tls: { mode: 'disable' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  accessMode: 'read-write',
  keySeparator: ':',
  scanCount: 500,
  databaseFilter: 'with-keys'
};

function target(config: Partial<RedisConfig> = {}, over: Partial<RedisTarget> = {}): RedisTarget {
  return {
    connectionId: 'c1',
    revision: 1,
    config: { ...CONFIG, ...config },
    password: 'fake-secret-pass-1',
    sshPassword: undefined,
    ...over
  };
}

const TUNNEL: TunnelInfo = { id: 't1', localPort: 41000, close: async () => {} };

describe('redisEndpointOf', () => {
  it('dials the saved host, or 127.0.0.1 through a tunnel, and names the saved host for TLS', () => {
    expect(redisEndpointOf(target(), null, null)).toEqual({
      dialHost: 'cache.example',
      port: 6380,
      serverName: 'cache.example',
      tls: null,
      username: 'app',
      password: 'fake-secret-pass-1'
    });
    const through = redisEndpointOf(target(), TUNNEL, null);
    expect([through.dialHost, through.port, through.serverName]).toEqual([
      '127.0.0.1',
      41000,
      'cache.example'
    ]);
  });

  it('an empty user and an empty or absent password go as none', () => {
    const empty = redisEndpointOf(target({ username: '' }, { password: '' }), null, null);
    expect([empty.username, empty.password]).toEqual([null, null]);
    expect(redisEndpointOf(target({}, { password: undefined }), null, null).password).toBeNull();
  });

  it('strips one pair of IPv6 brackets and refuses an empty or padded host', () => {
    expect(redisEndpointOf(target({ host: '[::1]' }), null, null).dialHost).toBe('::1');
    expect(redisHostOf('[fe80::1]')).toBe('fe80::1');
    for (const host of ['', ' cache.example', 'cache.example ']) {
      expect(() => redisHostOf(host)).toThrow('A Redis host must not be empty');
    }
  });

  it('passes the TLS file texts through', () => {
    const files = { caPem: 'ca', certPem: 'cert', keyPem: 'key' };
    expect(redisEndpointOf(target(), null, files).tls).toEqual({ ...files, skipHostCheck: false });
    // The profile's switch reaches the transport.
    const skip = target({ tls: { mode: 'verify-system', skipHostCheck: true } });
    expect(redisEndpointOf(skip, null, files).tls?.skipHostCheck).toBe(true);
  });
});

describe('redisSshConfigOf', () => {
  it('copies the SSH password into the tunnel settings, and none without SSH', () => {
    const ssh = { host: 'jump.example', port: 22, username: 'jumper', authMethod: 'password' };
    expect(
      redisSshConfigOf(
        target({ ssh: ssh as RedisConfig['ssh'] }, { sshPassword: 'fake-ssh-pass-1' })
      )
    ).toEqual({
      enabled: true,
      host: 'jump.example',
      port: 22,
      username: 'jumper',
      authMethod: 'password',
      password: 'fake-ssh-pass-1',
      privateKeyPath: undefined,
      hostKey: undefined
    });
    expect(redisSshConfigOf(target())).toBeNull();
  });
});

describe('redisTlsFilesOf', () => {
  it('reads no file with TLS off, and only the client files with the system CAs', async () => {
    expect(await redisTlsFilesOf({ mode: 'disable' })).toBeNull();
    expect(await redisTlsFilesOf({ mode: 'verify-system' })).toEqual({
      caPem: null,
      certPem: null,
      keyPem: null
    });
    const cert = file('client.crt', 'CERT TEXT');
    const key = file('client.key', '-----BEGIN PRIVATE KEY-----\nKEY TEXT\n');
    expect(
      await redisTlsFilesOf({ mode: 'verify-system', clientCertPath: cert, clientKeyPath: key })
    ).toEqual({
      caPem: null,
      certPem: 'CERT TEXT',
      keyPem: '-----BEGIN PRIVATE KEY-----\nKEY TEXT\n'
    });
  });

  it('reads the CA file with verify-ca', async () => {
    const ca = file('ca.pem', 'CA TEXT');
    expect((await redisTlsFilesOf({ mode: 'verify-ca', caPath: ca }))?.caPem).toBe('CA TEXT');
  });

  it('names only the role and the path of a file it cannot read', async () => {
    const missing = join(dir, 'no-such.pem');
    const ca = await rejection(redisTlsFilesOf({ mode: 'verify-ca', caPath: missing }));
    expect(ca.message).toBe(`Cannot read the CA file ${missing}.`);
    const key = await rejection(
      redisTlsFilesOf({
        mode: 'verify-system',
        clientCertPath: file('c2.crt', 'CERT'),
        clientKeyPath: missing
      })
    );
    expect(key.message).toBe(`Cannot read the client key file ${missing}.`);
  });

  it('refuses an encrypted client key in both PEM forms', async () => {
    const cert = file('c3.crt', 'CERT');
    for (const text of [
      '-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n',
      '-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n'
    ]) {
      const key = file('encrypted.key', text);
      const error = await rejection(
        redisTlsFilesOf({ mode: 'verify-system', clientCertPath: cert, clientKeyPath: key })
      );
      expect(error.message).toBe(ENCRYPTED_KEY_TEXT);
    }
  });
});

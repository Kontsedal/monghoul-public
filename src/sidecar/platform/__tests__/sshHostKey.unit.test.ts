import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { ConnectionData, SSHConfig } from '@shared/connectionTypes';
import {
  checkHostKey,
  HostKeyChangedError,
  HostKeyUntrustedError,
  hostKeyAlgorithms,
  hostKeyOf
} from '@sidecar/platform/sshHostKey';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { rejection } from '@tests/helpers/rejection';
import { generateTestHostKey } from '@tests/helpers/servers/sshTestServer';
import { Server } from 'ssh2';

/**
 * SSH host-key verification. The pure parts first, then the tunnel manager against an in-process
 * ssh2 server, which counts the authentication attempts it receives: a refused key must reach the
 * server with none.
 */

/** A host key in SSH wire format: the length-prefixed type name, then a body. */
function blob(type: string, body: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(type.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), body]);
}

describe('hostKeyOf', () => {
  it('reads the key type and computes the unpadded SHA-256 fingerprint of the whole key', () => {
    const key = blob('ssh-ed25519', Buffer.alloc(36, 7));
    const digest = createHash('sha256').update(key).digest('base64');
    expect(digest.endsWith('=')).toBe(true);
    expect(hostKeyOf(key)).toEqual({
      keyType: 'ssh-ed25519',
      sha256: `SHA256:${digest.replace(/=+$/, '')}`
    });
    expect(hostKeyOf(key).sha256).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  });

  it('names a key it cannot read "unknown", and still fingerprints it', () => {
    expect(hostKeyOf(Buffer.from([0, 0, 0, 50, 1, 2])).keyType).toBe('unknown');
    expect(hostKeyOf(Buffer.from([0, 0])).keyType).toBe('unknown');
    expect(hostKeyOf(Buffer.from([0, 0, 0, 0, 9])).keyType).toBe('unknown');
    expect(hostKeyOf(Buffer.from([0, 0])).sha256).toMatch(/^SHA256:/);
  });
});

describe('checkHostKey', () => {
  const offered = { host: 'bastion', port: 22, keyType: 'ssh-ed25519', sha256: 'SHA256:a' };

  it('answers untrusted when no key is recorded', () => {
    const error = checkHostKey(offered, undefined);
    expect(error).toBeInstanceOf(HostKeyUntrustedError);
    expect(error?.code).toBe('HOST_KEY_UNTRUSTED');
    expect(error?.message).toBe(
      'The SSH host key of bastion:22 is not trusted yet. Connect to the connection from the Monghoul sidebar once to trust it.'
    );
  });

  it('lets the recorded key through', () => {
    expect(checkHostKey(offered, { keyType: 'ssh-ed25519', sha256: 'SHA256:a' })).toBeNull();
  });

  it('answers changed for another fingerprint, and for the same fingerprint of another type', () => {
    for (const recorded of [
      { keyType: 'ssh-ed25519', sha256: 'SHA256:b' },
      { keyType: 'ssh-rsa', sha256: 'SHA256:a' }
    ]) {
      const error = checkHostKey(offered, recorded);
      expect(error).toBeInstanceOf(HostKeyChangedError);
      expect(error?.code).toBe('HOST_KEY_CHANGED');
      expect((error as HostKeyChangedError).recorded).toEqual(recorded);
    }
    expect(checkHostKey(offered, { keyType: 'ssh-ed25519', sha256: 'SHA256:b' })?.message).toBe(
      'The SSH host key of bastion:22 changed. Recorded: ssh-ed25519 SHA256:b. Offered: ' +
        "ssh-ed25519 SHA256:a. Monghoul refused the connection. If the server's key changed on " +
        'purpose, forget the recorded key in the connection editor.'
    );
  });
});

describe('hostKeyAlgorithms', () => {
  it('keeps the default order with no recorded key, or one of a type it does not know', () => {
    expect(hostKeyAlgorithms(undefined)).toBeUndefined();
    expect(hostKeyAlgorithms({ keyType: 'ssh-dss', sha256: 'SHA256:a' })).toBeUndefined();
  });

  it('removes, then puts in front, the algorithms of the recorded type, in that key order', () => {
    const rsa = hostKeyAlgorithms({ keyType: 'ssh-rsa', sha256: 'SHA256:a' });
    expect(rsa).toEqual({
      remove: ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'],
      prepend: ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'],
      append: []
    });
    // ssh2 applies the keys in insertion order: a prepend before the remove would do nothing.
    expect(Object.keys(rsa ?? {})).toEqual(['remove', 'prepend', 'append']);
  });

  it('gives ssh2 an order that starts with the recorded type and keeps the others', () => {
    const { generateAlgorithmList } = require('ssh2/lib/utils') as {
      generateAlgorithmList: (list: unknown, defaults: string[], supported: string[]) => string[];
    };
    const constants = require('ssh2/lib/protocol/constants') as {
      DEFAULT_SERVER_HOST_KEY: string[];
      SUPPORTED_SERVER_HOST_KEY: string[];
    };
    const order = generateAlgorithmList(
      hostKeyAlgorithms({ keyType: 'ecdsa-sha2-nistp384', sha256: 'SHA256:a' }),
      constants.DEFAULT_SERVER_HOST_KEY,
      constants.SUPPORTED_SERVER_HOST_KEY
    );
    expect(order[0]).toBe('ecdsa-sha2-nistp384');
    expect([...order].sort()).toEqual([...constants.DEFAULT_SERVER_HOST_KEY].sort());
  });
});

describe('the tunnel manager checks the key before authentication', () => {
  const { key: hostKey, parsed } = generateTestHostKey();
  const serverKey = hostKeyOf(parsed.getPublicSSH());

  let server: Server;
  let port = 0;
  let authAttempts = 0;

  beforeAll(async () => {
    server = new Server({ hostKeys: [hostKey.private] }, (client) => {
      client.on('authentication', (ctx) => {
        authAttempts++;
        if (ctx.method === 'password' && ctx.password === 'pw') ctx.accept();
        else ctx.reject(['password']);
      });
      client.on('error', () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(() => {
    server.close();
  });

  const ssh = (overrides: Partial<SSHConfig> = {}): SSHConfig => ({
    enabled: true,
    host: '127.0.0.1',
    port,
    username: 'u',
    authMethod: 'password',
    password: 'pw',
    ...overrides
  });

  it('with no recorded key: refuses, offers the server key, and sends no authentication', async () => {
    authAttempts = 0;
    const manager = new SSHTunnelService();
    const error = await rejection(manager.createTunnel(ssh(), '127.0.0.1', 27017));
    expect(error).toBeInstanceOf(HostKeyUntrustedError);
    expect((error as HostKeyUntrustedError).offered).toEqual({
      host: '127.0.0.1',
      port,
      ...serverKey
    });
    expect(authAttempts).toBe(0);
    expect(manager.getActiveTunnelCount()).toBe(0);
  });

  it('with another recorded key: refuses as changed, and sends no authentication', async () => {
    authAttempts = 0;
    const recorded = { keyType: 'ssh-ed25519', sha256: `SHA256:${'B'.repeat(43)}` };
    const error = await rejection(
      new SSHTunnelService().createTunnel(ssh({ hostKey: recorded }), '127.0.0.1', 27017)
    );
    expect(error).toBeInstanceOf(HostKeyChangedError);
    expect((error as HostKeyChangedError).recorded).toEqual(recorded);
    expect(authAttempts).toBe(0);
  });

  it('with the recorded key: authenticates and opens the tunnel', async () => {
    authAttempts = 0;
    const manager = new SSHTunnelService();
    const tunnel = await manager.createTunnel(ssh({ hostKey: serverKey }), '127.0.0.1', 27017);
    expect(authAttempts).toBeGreaterThan(0);
    expect(manager.getActiveTunnelCount()).toBe(1);
    await tunnel.close();
  });

  it('keeps the other failures as they were: a wrong password with the recorded key', async () => {
    const error = await rejection(
      new SSHTunnelService().createTunnel(
        ssh({ hostKey: serverKey, password: 'nope' }),
        '127.0.0.1',
        27017
      )
    );
    expect(error).not.toBeInstanceOf(HostKeyChangedError);
    expect(error).not.toBeInstanceOf(HostKeyUntrustedError);
    expect((error as Error).message).toStartWith('SSH connection failed: ');
  });

  /** A profile that reaches MongoDB through the test server. Nothing listens behind it. */
  const profile = (overrides: Partial<SSHConfig> = {}): ConnectionData => ({
    id: 'p1',
    name: 'Through SSH',
    uri: 'mongodb://10.0.0.9:27017',
    sshConfig: ssh(overrides)
  });

  it("a worker's address (resolveUri) checks the key through the same manager", async () => {
    authAttempts = 0;
    const factory = new MongoClientFactory(new SSHTunnelService());
    const error = await rejection(factory.resolveUri(profile()));
    expect(error).toBeInstanceOf(HostKeyUntrustedError);
    expect(authAttempts).toBe(0);

    const resolved = await factory.resolveUri(profile({ hostKey: serverKey }));
    expect(resolved.uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:\d+/);
    await resolved.close();
  });

  it("a one-shot client's tunnel failure keeps the refusal as its cause", async () => {
    const factory = new MongoClientFactory(new SSHTunnelService());
    const error = await rejection<Error>(factory.createClient(profile()));
    expect(error.message).toStartWith('SSH tunnel creation failed: The SSH host key of 127.0.0.1:');
    expect(error.cause).toBeInstanceOf(HostKeyUntrustedError);
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { SSHConfig } from '@shared/connectionTypes';
import { HostKeyChangedError, HostKeyUntrustedError } from '@sidecar/platform/sshHostKey';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { callTool, executeQuery, payloadOf } from '@tests/helpers/app/mcpV2';
import { addConnection } from '@tests/helpers/app/profileRoutes';
import { rejection } from '@tests/helpers/rejection';
import { getContainerIp, isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { containerHostKeys, offeredHostKey } from '@tests/helpers/servers/sshHostKey';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const SSH_PORT = TEST_PORTS.SSH_SERVER;

/**
 * Skipped unless the SSH server container is actually up. Probing once (~ms) beats letting
 * `waitForMongo` retry for 30s and then fail: across the six infra-gated suites that
 * wait accounted for 181s of the integration suite's 210s, and reported a missing
 * container as a broken test. Start it with `bun run test:docker:up`.
 */
const SERVICE_UP = await isServiceUp(SSH_PORT);

/**
 * `mongodb-ssh-only` has no port mapping, so the only route to it from the host is the Docker
 * bridge, and whether the host can take that route is a property of the OPERATING SYSTEM, not of
 * this app:
 *
 *   - Docker Desktop (Windows, macOS) runs the engine in a VM and does not route the bridge to
 *     the host, so the container is genuinely unreachable and the premise below holds.
 *   - Linux, including every GitHub Actions runner, routes the bridge directly, so a connect to
 *     the container IP SUCCEEDS.
 *
 * So the premise test is gated on a probe: where the host can reach the bridge, the assertion is
 * skipped and the tunnel tests below prove less (they still exercise the tunnel; they do not
 * prove it was the ONLY way in).
 */
const mongoIp = SERVICE_UP ? getContainerIp('monghoul-test-ssh-only') : '';
const BRIDGE_ROUTABLE_FROM_HOST = SERVICE_UP ? await isServiceUp(27017, 2000, mongoIp) : false;

describe.skipIf(!SERVICE_UP)('SSH Tunnel Tests', () => {
  it.skipIf(BRIDGE_ROUTABLE_FROM_HOST)(
    'cannot connect directly to SSH-only MongoDB (no port mapping)',
    async () => {
      // Verify the container is genuinely unreachable from the host
      const client = new MongoClient(`mongodb://${mongoIp}:27017`, {
        directConnection: true,
        serverSelectionTimeoutMS: 3000
      });
      await rejection(client.connect());
    }
  );

  it('should connect through SSH tunnel to otherwise-unreachable MongoDB', async () => {
    // A manager of its own: no provider runtime is registered here.
    const tunnelManager = new SSHTunnelService();

    const tunnel = await tunnelManager.createTunnel(
      {
        enabled: true,
        host: 'localhost',
        port: SSH_PORT,
        username: 'testuser',
        authMethod: 'password',
        password: 'testpass',
        // The server's key, recorded as a user's trust would record it.
        hostKey: await offeredHostKey(SSH_PORT)
      },
      mongoIp,
      27017
    );

    // The listener takes the port the system gives; the counter that
    // started at 27100 is gone. Linux, macOS and Windows give ports from 32768 up.
    expect(tunnel.localPort).toBeGreaterThanOrEqual(32768);
    try {
      const client = new MongoClient(`mongodb://127.0.0.1:${tunnel.localPort}`, {
        directConnection: true,
        serverSelectionTimeoutMS: 10000
      });
      await client.connect();
      const result = await client.db('admin').command({ ping: 1 });
      expect(result['ok']).toBe(1);
      await client.close();
    } finally {
      await tunnel.close();
    }
  });

  /**
   * Host-key verification against a real OpenSSH server. The container has an ED25519, an ECDSA and
   * an RSA key, and `ssh-keygen -l` gives OpenSSH's own fingerprints to compare with.
   */
  describe('host keys', () => {
    const ssh = (overrides: Partial<SSHConfig> = {}): SSHConfig => ({
      enabled: true,
      host: 'localhost',
      port: SSH_PORT,
      username: 'testuser',
      authMethod: 'password',
      password: 'testpass',
      ...overrides
    });
    const open = (config: SSHConfig) => new SSHTunnelService().createTunnel(config, mongoIp, 27017);

    it('with no recorded key, refuses before authentication and names the offered key', async () => {
      // A wrong password: the answer is the untrusted key, not an authentication failure, so the
      // check ran before any authentication.
      const error = await rejection(open(ssh({ password: 'wrong' })));
      expect(error).toBeInstanceOf(HostKeyUntrustedError);
      const offered = (error as HostKeyUntrustedError).offered;
      expect(offered).toEqual({
        host: 'localhost',
        port: SSH_PORT,
        keyType: 'ssh-ed25519',
        sha256: containerHostKeys('monghoul-test-ssh')['ssh-ed25519'] ?? 'missing'
      });
    });

    it('computes the fingerprint OpenSSH prints for the key', async () => {
      const keys = containerHostKeys('monghoul-test-ssh');
      expect(Object.keys(keys).sort()).toEqual(['ecdsa-sha2-nistp256', 'ssh-ed25519', 'ssh-rsa']);
      expect(await offeredHostKey(SSH_PORT)).toEqual({
        keyType: 'ssh-ed25519',
        sha256: keys['ssh-ed25519'] ?? 'missing'
      });
    });

    it('asks for the recorded key type first, so a server with several keys offers it', async () => {
      // ssh2 asks for ED25519 first by default; with the RSA key recorded, the server must offer
      // RSA, or the check would answer a changed key.
      const keys = containerHostKeys('monghoul-test-ssh');
      for (const keyType of ['ssh-rsa', 'ecdsa-sha2-nistp256'] as const) {
        const tunnel = await open(ssh({ hostKey: { keyType, sha256: keys[keyType] ?? '' } }));
        await tunnel.close();
      }
    });

    it('refuses a server whose key is not the recorded one, and names both', async () => {
      const recorded = { keyType: 'ssh-ed25519', sha256: `SHA256:${'A'.repeat(43)}` };
      const error = await rejection(open(ssh({ hostKey: recorded })));
      expect(error).toBeInstanceOf(HostKeyChangedError);
      const changed = error as HostKeyChangedError;
      expect(changed.recorded).toEqual(recorded);
      expect(changed.offered.sha256).toBe(
        containerHostKeys('monghoul-test-ssh')['ssh-ed25519'] ?? ''
      );
      expect(changed.message).toContain(recorded.sha256);
      expect(changed.message).toContain(changed.offered.sha256);
    });

    it('refuses a recorded key of the right type with another fingerprint', async () => {
      const keys = containerHostKeys('monghoul-test-ssh');
      const error = await rejection(
        open(ssh({ hostKey: { keyType: 'ssh-rsa', sha256: keys['ssh-ed25519'] ?? '' } }))
      );
      expect(error).toBeInstanceOf(HostKeyChangedError);
    });
  });

  /**
   * An MCP call is an unattended connect. With no recorded host key it fails, and it trusts
   * nothing: the profile still has no key, and the next call fails the same way. Only the user's
   * trust in the app writes a key (`providerProfiles.trustHostKey`).
   */
  describe('an MCP-started connect with no recorded host key', () => {
    let app: TestApp;
    let mcp: Client;
    let connectionId: string;

    beforeEach(async () => {
      app = await createTestApp(`mt41-${Math.random().toString(36).slice(2, 8)}`);
      // No review: the assistant's query connects at once, with nobody at the app.
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
      });
      mcp = await app.connectMCP();
      const profile = await addConnection(app, {
        name: 'Behind SSH',
        uri: `mongodb://${mongoIp}:27017`,
        sshConfig: {
          enabled: true,
          host: 'localhost',
          port: SSH_PORT,
          username: 'testuser',
          authMethod: 'password',
          password: 'testpass'
        }
      });
      connectionId = profile.id;
      expect(profile.sshConfig?.hostKey).toBeUndefined();
    });

    afterEach(() => app.cleanup());

    const recordedKey = async () =>
      (await app.profiles()).find((row) => row.id === connectionId)?.sshConfig?.hostKey;
    const untrusted = `The SSH host key of localhost:${SSH_PORT} is not trusted yet`;

    it('resource_list refuses with the untrusted host key and records no key', async () => {
      for (let call = 0; call < 2; call++) {
        const answer = await callTool(mcp, 'resource_list', { connectionId });
        expect(answer.isError).toBe(true);
        expect(answer.text).toContain(untrusted);
        expect(await recordedKey()).toBeUndefined();
      }
    });

    it('query_execute refuses with the untrusted host key and records no key', async () => {
      for (let call = 0; call < 2; call++) {
        const answer = await executeQuery(mcp, {
          connectionId,
          dbName: 'admin',
          code: 'db.runCommand({ ping: 1 })'
        });
        // The run fails at the tunnel: a completed operation with an error outcome.
        expect(answer.isError).toBe(true);
        expect(answer.json).toMatchObject({ state: 'completed', outcome: 'error' });
        expect(payloadOf(answer.json).error).toContain(untrusted);
        expect(await recordedKey()).toBeUndefined();
      }
    });
  });
});

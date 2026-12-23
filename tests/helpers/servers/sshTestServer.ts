import type { AddressInfo } from 'node:net';
import { Server, utils } from 'ssh2';
import type { SSHHostKey } from '../../../src/shared/connectionTypes';
import { hostKeyOf } from '../../../src/sidecar/platform/sshHostKey';

/**
 * An in-process SSH server with a fresh ED25519 host key, for host-key cases that need no Docker.
 * It accepts the password `pw` and counts the authentication attempts it receives. It forwards
 * nothing: a tunnel through it opens, and a MongoDB client behind it fails.
 */
export interface SshTestServer {
  port: number;
  /** The server's host key as the app records it. */
  hostKey: SSHHostKey;
  /** Authentication attempts since the start, or since the last `resetCount`. */
  authAttempts: () => number;
  resetCount: () => void;
  close: () => Promise<void>;
}

/**
 * A fresh ED25519 key pair that `ssh2` can parse. About one generated key in 200 fails
 * `utils.parseKey` (measured 2026-10-11: 14 of 3000 on ssh2 1.17), which made the suites that
 * build a server flaky, so a key that does not parse is generated again.
 */
export function generateTestHostKey() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const key = utils.generateKeyPairSync('ed25519');
    const parsed = utils.parseKey(key.private);
    if (!(parsed instanceof Error) && !Array.isArray(parsed)) return { key, parsed };
  }
  throw new Error('no parseable test host key in 20 attempts');
}

export async function startSshTestServer(): Promise<SshTestServer> {
  const { key, parsed } = generateTestHostKey();
  let attempts = 0;
  const server = new Server({ hostKeys: [key.private] }, (client) => {
    client.on('authentication', (ctx) => {
      attempts++;
      if (ctx.method === 'password' && ctx.password === 'pw') ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    hostKey: hostKeyOf(parsed.getPublicSSH()),
    authAttempts: () => attempts,
    resetCount: () => {
      attempts = 0;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

import { execFileSync } from 'node:child_process';
import type { SSHHostKey } from '../../../src/shared/connectionTypes';
import { HostKeyUntrustedError } from '../../../src/sidecar/platform/sshHostKey';
import { SSHTunnelService } from '../../../src/sidecar/platform/sshTunnelService';

/**
 * The host key the test SSH server offers by default, read the way the app reads it: a connect with
 * no recorded key stops at the handshake and answers the offered key. The SSH suites record it, as
 * a user's trust would, before they connect.
 */
export async function offeredHostKey(port: number): Promise<SSHHostKey> {
  try {
    const tunnel = await new SSHTunnelService().createTunnel(
      {
        enabled: true,
        host: 'localhost',
        port,
        username: 'testuser',
        authMethod: 'password',
        password: 'testpass'
      },
      '127.0.0.1',
      27017
    );
    await tunnel.close();
  } catch (error) {
    if (error instanceof HostKeyUntrustedError) {
      return { keyType: error.offered.keyType, sha256: error.offered.sha256 };
    }
    throw error;
  }
  throw new Error('The SSH server connected with no recorded host key');
}

/**
 * The SHA-256 fingerprints `ssh-keygen -l` prints for the container's host keys, by OpenSSH's
 * key type name. OpenSSH's own computation, to compare the app's against.
 */
export function containerHostKeys(container: string): Record<string, string> {
  const output = execFileSync(
    'docker',
    [
      'exec',
      container,
      'sh',
      '-c',
      'for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done'
    ],
    { encoding: 'utf8' }
  );
  const typeNames: Record<string, string> = {
    ED25519: 'ssh-ed25519',
    ECDSA: 'ecdsa-sha2-nistp256',
    RSA: 'ssh-rsa'
  };
  const keys: Record<string, string> = {};
  for (const line of output.trim().split('\n')) {
    const match = /^\d+ (SHA256:\S+) .*\((\w+)\)$/.exec(line.trim());
    const type = match ? typeNames[match[2] ?? ''] : undefined;
    if (match?.[1] && type) keys[type] = match[1];
  }
  return keys;
}

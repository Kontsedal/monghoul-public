/**
 * Where and how a profile's Redis connection connects, shared by the pool (`redisConnections.ts`)
 * and Test Connection.
 * - The saved host loses one pair of IPv6 brackets; it is the dial address and the TLS name, also
 *   through an SSH tunnel (which dials 127.0.0.1 at the tunnel's port).
 * - An empty user is no user (sent as `default`; `AUTH ""` answers WRONGPASS); an empty password is
 *   none.
 * - TLS files are read at connect; errors name the path, never the text. An encrypted client key is
 *   refused (no passphrase support). `skipHostCheck` skips the name check only.
 */
import { readFile } from 'node:fs/promises';
import type { SSHConfig } from '@shared/connectionTypes';
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { RedisConfig, RedisTls } from '@shared/providers/redis/redisConfig';
import type { SSHTunnel, TunnelInfo } from '../../../platform/sshTunnelService';
import { networkConnectionSecrets } from '../../profile/connectionSecrets';
import type { SqlTarget } from '../../sql/profile/sqlTarget';
import type { RedisEndpoint } from './redisConnection';

export type RedisTarget = SqlTarget<RedisConfig>;

/** The profile facts of a generation's open row: its name, and what a message can echo. */
export const redisOpenFacts = (target: RedisTarget) => ({
  providerId: REDIS_PROVIDER_ID,
  connectionId: target.connectionId,
  label: target.name ?? 'Redis',
  configRevision: target.revision,
  secrets: networkConnectionSecrets(target)
});

/** The PEM texts of a TLS profile; each null when the profile names no file. */
export interface RedisTlsFiles {
  caPem: string | null;
  certPem: string | null;
  keyPem: string | null;
}

/** The text of an encrypted private key: PKCS#8 `ENCRYPTED PRIVATE KEY` or `Proc-Type: 4,ENCRYPTED`. */
const ENCRYPTED_KEY = /-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type:\s*4,ENCRYPTED/;

export const ENCRYPTED_KEY_TEXT =
  'The client key is encrypted. Monghoul takes no passphrase for it. Use an unencrypted key file.';

/** The saved host in the form the dial, the tunnel and the TLS check share (no IPv6 brackets). */
export function redisHostOf(savedHost: string): string {
  if (savedHost.length === 0 || savedHost.trim() !== savedHost) {
    throw new Error('A Redis host must not be empty or have outer whitespace.');
  }
  return savedHost.replace(/^\[(.*)\]$/, '$1');
}

/** The SSH settings of the tunnel, in the shape `SSHTunnelService` takes. */
export function redisSshConfigOf(target: RedisTarget): SSHConfig | null {
  const ssh = target.config.ssh;
  if (!ssh) return null;
  return {
    enabled: true,
    host: ssh.host,
    port: ssh.port,
    username: ssh.username,
    authMethod: ssh.authMethod,
    password: target.sshPassword,
    privateKeyPath: ssh.privateKeyPath,
    hostKey: ssh.hostKey
  };
}

/** The text of one TLS file; a failure names the file's role and path only. */
async function readPem(path: string | undefined, role: string): Promise<string | null> {
  if (path === undefined) return null;
  try {
    return await readFile(path, 'utf8');
  } catch {
    throw new Error(`Cannot read the ${role} file ${path}.`);
  }
}

/** The TLS files of a profile, or null with TLS off. The texts never reach a log or a reply. */
export async function redisTlsFilesOf(tls: RedisTls): Promise<RedisTlsFiles | null> {
  if (tls.mode === 'disable') return null;
  const [caPem, certPem, keyPem] = await Promise.all([
    tls.mode === 'verify-ca' ? readPem(tls.caPath, 'CA') : Promise.resolve(null),
    readPem(tls.clientCertPath, 'client certificate'),
    readPem(tls.clientKeyPath, 'client key')
  ]);
  if (keyPem !== null && ENCRYPTED_KEY.test(keyPem)) throw new Error(ENCRYPTED_KEY_TEXT);
  return { caPem, certPem, keyPem };
}

/** Where a connection of the target goes: the saved host, or the tunnel's 127.0.0.1 port. */
export function redisEndpointOf(
  target: RedisTarget,
  tunnel: TunnelInfo | null,
  tlsFiles: RedisTlsFiles | null
): RedisEndpoint {
  const { config } = target;
  const host = redisHostOf(config.host);
  return {
    dialHost: tunnel ? '127.0.0.1' : host,
    port: tunnel ? tunnel.localPort : config.port,
    serverName: host,
    tls: tlsFiles && { ...tlsFiles, skipHostCheck: config.tls.skipHostCheck === true },
    username: config.username === '' ? null : config.username,
    password: target.password ? target.password : null
  };
}

/** Opens the target's tunnel, or none for a direct profile. */
export function openRedisTunnel(
  tunnels: SSHTunnel,
  target: RedisTarget,
  signal: AbortSignal
): Promise<TunnelInfo | null> {
  const ssh = redisSshConfigOf(target);
  if (!ssh) return Promise.resolve(null);
  return tunnels.createTunnel(ssh, redisHostOf(target.config.host), target.config.port, signal);
}

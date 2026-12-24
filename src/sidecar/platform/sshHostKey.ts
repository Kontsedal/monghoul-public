/**
 * SSH host-key verification.
 *
 * The tunnel manager checks the key a server offers before any authentication is sent. A profile
 * with a recorded key connects only to a server that offers that key. A profile with none stops
 * at the handshake and answers `HostKeyUntrustedError` with the offered key, so the user can
 * check it and trust it. Nothing here trusts a key: only the user's answer to the dialog does.
 */
import { createHash } from 'node:crypto';
import type { OfferedHostKey, SSHHostKey } from '@shared/connectionTypes';
import { HOST_KEY_CHANGED, HOST_KEY_UNTRUSTED } from '@shared/providers/providerErrors';
import type { ServerHostKeyAlgorithm } from 'ssh2';

/**
 * The key type and the fingerprint of a host key in SSH wire format: a length-prefixed type name,
 * then the key. The fingerprint is OpenSSH's: `SHA256:` and the unpadded base64 of the SHA-256.
 */
export function hostKeyOf(blob: Buffer): SSHHostKey {
  const typeLength = blob.length >= 4 ? blob.readUInt32BE(0) : 0;
  const keyType =
    typeLength > 0 && 4 + typeLength <= blob.length
      ? blob.subarray(4, 4 + typeLength).toString('latin1')
      : 'unknown';
  const digest = createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
  return { keyType, sha256: `SHA256:${digest}` };
}

/**
 * The host-key algorithms that prove a key of this type. An RSA key signs with SHA-2 on a current
 * server, under its own algorithm names; every other type has one name.
 */
const ALGORITHMS_BY_KEY_TYPE: Record<string, ServerHostKeyAlgorithm[]> = {
  'ssh-rsa': ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'],
  'ssh-ed25519': ['ssh-ed25519'],
  'ecdsa-sha2-nistp256': ['ecdsa-sha2-nistp256'],
  'ecdsa-sha2-nistp384': ['ecdsa-sha2-nistp384'],
  'ecdsa-sha2-nistp521': ['ecdsa-sha2-nistp521']
};

/**
 * The ssh2 `algorithms.serverHostKey` setting that asks for the recorded key's type first, so a
 * server with several keys offers the recorded one. The other types stay in the list: a server
 * that dropped the recorded type then offers another key, and the check answers that the key
 * changed instead of a bare handshake failure. ssh2's `prepend` skips a name already in its
 * default list, so the names are removed first and then put in front. ssh2 applies the keys in
 * insertion order. `undefined` keeps ssh2's default order.
 */
export function hostKeyAlgorithms(
  recorded: SSHHostKey | undefined
): Record<'remove' | 'prepend' | 'append', ServerHostKeyAlgorithm[]> | undefined {
  const preferred = recorded ? ALGORITHMS_BY_KEY_TYPE[recorded.keyType] : undefined;
  if (!preferred) return undefined;
  return { remove: preferred, prepend: preferred, append: [] };
}

/** Whether the offered key is the recorded one. The type and the fingerprint must both match. */
function sameHostKey(a: SSHHostKey, b: SSHHostKey): boolean {
  return a.keyType === b.keyType && a.sha256 === b.sha256;
}

/**
 * The server offered a key the profile has not recorded. The connect stopped before
 * authentication. The text is what an unattended caller sees: the app asks the user instead.
 */
export class HostKeyUntrustedError extends Error {
  readonly code = HOST_KEY_UNTRUSTED;
  readonly offered: OfferedHostKey;

  constructor(offered: OfferedHostKey) {
    super(
      `The SSH host key of ${offered.host}:${offered.port} is not trusted yet. Connect to the connection from the Monghoul sidebar once to trust it.`
    );
    this.name = 'HostKeyUntrustedError';
    this.offered = offered;
  }
}

/** The server offered a key other than the recorded one. The connection was refused. */
export class HostKeyChangedError extends Error {
  readonly code = HOST_KEY_CHANGED;
  readonly offered: OfferedHostKey;
  readonly recorded: SSHHostKey;

  constructor(offered: OfferedHostKey, recorded: SSHHostKey) {
    super(
      `The SSH host key of ${offered.host}:${offered.port} changed. ` +
        `Recorded: ${recorded.keyType} ${recorded.sha256}. ` +
        `Offered: ${offered.keyType} ${offered.sha256}. ` +
        "Monghoul refused the connection. If the server's key changed on purpose, forget the " +
        'recorded key in the connection editor.'
    );
    this.name = 'HostKeyChangedError';
    this.offered = offered;
    this.recorded = recorded;
  }
}

export type HostKeyError = HostKeyUntrustedError | HostKeyChangedError;

/**
 * The decision for one offered key: `null` lets the handshake go on, an error stops it. A pure
 * function, so each outcome has its own test without a server.
 */
export function checkHostKey(
  offered: OfferedHostKey,
  recorded: SSHHostKey | undefined
): HostKeyError | null {
  if (!recorded) return new HostKeyUntrustedError(offered);
  if (!sameHostKey(offered, recorded)) return new HostKeyChangedError(offered, recorded);
  return null;
}

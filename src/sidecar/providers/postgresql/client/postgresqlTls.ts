/**
 * The `pg` TLS settings of a PostgreSQL profile.
 *
 * - `disable`: no TLS.
 * - `require`: TLS with no certificate check. The selector says so.
 * - `verify-full`: TLS, a trusted chain and the saved host's identity. A profile CA replaces the
 *   default roots for this profile. A DNS name goes to `servername`; an IP literal is checked by
 *   `checkServerIdentity` with that IP, because an IP is not a valid SNI name.
 *
 * `pg` 8.23.1 sets `servername` to the dial host when that host is a name, over the value given.
 * Through an SSH tunnel the client dials the tunnel's local port, so it dials `127.0.0.1` (an IP),
 * and the identity stays the saved host. A direct connection dials the saved host itself.
 *
 * The CA is PEM text the sidecar read from the profile's path; the result holds it only for the
 * driver and never goes into a log or a reply.
 */
import { isIP } from 'node:net';
import { type ConnectionOptions, checkServerIdentity, type PeerCertificate } from 'node:tls';

type PostgresTlsMode = 'disable' | 'require' | 'verify-full';

export type PostgresTlsInput = {
  mode: PostgresTlsMode;
  /** The database host the profile saved: the identity to verify. */
  savedHost: string;
  /** PEM text of the profile's CA; absent means the runtime's trust store. */
  caPem?: string;
};

/**
 * The saved host in the one form the dial, the tunnel and the identity check share: the brackets
 * of an IPv6 literal removed. An empty host, or one with outer whitespace, is refused,
 * because TLS would then fall back to the dial host as the identity.
 */
export function postgresHostOf(savedHost: string): string {
  if (savedHost.length === 0 || savedHost.trim() !== savedHost) {
    throw new Error('A PostgreSQL host must not be empty or have outer whitespace.');
  }
  return savedHost.replace(/^\[(.*)\]$/, '$1');
}

/**
 * The value for `pg`'s `ssl` setting. `require` with a CA is refused: libpq checks the
 * chain in that case, and this mode does not, so a profile that names a CA must use
 * `verify-full`.
 */
export function postgresTlsOptions(input: PostgresTlsInput): false | ConnectionOptions {
  if (input.mode === 'disable') return false;
  if (input.mode === 'require') {
    if (input.caPem !== undefined) {
      throw new Error('A CA needs the verify-full mode: require does not check the chain.');
    }
    return { rejectUnauthorized: false };
  }
  const trust: ConnectionOptions = { rejectUnauthorized: true };
  if (input.caPem !== undefined) trust.ca = input.caPem;
  const host = postgresHostOf(input.savedHost);
  if (isIP(host)) {
    // A zone (`fe80::1%eth0`) belongs to the dial, not to the certificate.
    const ip = host.replace(/%.*$/, '');
    return {
      ...trust,
      checkServerIdentity: (_dialled: string, cert: PeerCertificate) =>
        checkServerIdentity(ip, cert)
    };
  }
  // SNI carries no trailing dot and no case (RFC 6066).
  return { ...trust, servername: host.toLowerCase().replace(/\.$/, '') };
}

/** The host `pg` dials: the tunnel's loopback IP, or the saved host for a direct connection. */
export function postgresDialHost(savedHost: string, tunnelled: boolean): string {
  return tunnelled ? '127.0.0.1' : postgresHostOf(savedHost);
}

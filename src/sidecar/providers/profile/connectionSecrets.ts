/**
 * What a driver's message can echo about a connection: the host, the
 * user, the passwords, the SSH hop, a key's path and, for MongoDB, the URI and its hosts. A test's
 * row and an open's row hand this list to the attempt recorder, which hides each value.
 *
 * The module imports shared types only, so the connection pool and each engine's contexts can
 * read it with no import cycle.
 */
import type { ConnectionData } from '@shared/connectionTypes';
import { type NetworkProfileConfig, sshOf } from '@shared/providers/sql/sqlProfile';
import type { AttemptSecret as Secret } from '../../operations/connectionAttempts';

/** A password: the recorder hides it where a message echoes it, not as a word. */
const password = (value: string | null | undefined): Secret => ({ password: value });

/** The TLS file paths of a profile: a missing file's error names its path. */
function tlsPaths(config: NetworkProfileConfig): Secret[] {
  const tls = (
    config as { tls?: { caPath?: string; clientCertPath?: string; clientKeyPath?: string } }
  ).tls;
  return [tls?.caPath, tls?.clientCertPath, tls?.clientKeyPath];
}

/** What a network engine's message can echo: its host, user, passwords and SSH hop. */
export function networkConnectionSecrets(target: {
  config: NetworkProfileConfig;
  password: string | undefined;
  sshPassword: string | undefined;
}): Secret[] {
  const ssh = sshOf(target.config);
  return [
    target.config.host,
    target.config.username,
    password(target.password),
    password(target.sshPassword),
    ssh?.host,
    ssh?.username,
    ssh?.privateKeyPath,
    ...tlsPaths(target.config)
  ];
}

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/**
 * The user, the password, the hosts and the proxy host of a MongoDB URI: a message names one of
 * them, not the whole URI.
 */
function uriParts(uri: string): Secret[] {
  const match = /^[a-z+]+:\/\/(?:([^@/?]*)@)?([^/?]*)/i.exec(uri);
  const [user = '', secret = ''] = (match?.[1] ?? '').split(':');
  const hosts = (match?.[2] ?? '')
    .split(',')
    .map((host) => host.replace(/:\d+$/, '').replace(/^\[|\]$/g, ''));
  const proxy = /[?&]proxyHost=([^&]+)/.exec(uri)?.[1];
  return [...[user, ...hosts, proxy ?? ''].map(decoded), password(decoded(secret))];
}

/** What a MongoDB driver's message can echo: the URI, its hosts, each credential and key path. */
export function mongoConnectionSecrets(payload: Omit<ConnectionData, 'id'>): Secret[] {
  return [
    password(payload.uri),
    ...uriParts(payload.uri),
    payload.username,
    password(payload.password),
    payload.ldapUsername,
    payload.x509CertificatePath,
    password(payload.x509CertificatePassphrase),
    payload.awsAccessKeyId,
    password(payload.awsSecretAccessKey),
    password(payload.awsSessionToken),
    password(payload.proxyPassword),
    password(payload.tlsCertificateKeyFilePassword),
    password(payload.uriAwsSessionToken),
    payload.sslConfig?.caCertificatePath,
    payload.sshConfig?.host,
    payload.sshConfig?.username,
    password(payload.sshConfig?.password),
    payload.sshConfig?.privateKeyPath
  ];
}

import {
  type MongoProfileView,
  type MongoSecretField,
  type SecretPresence,
  toMongoProfileInput
} from '@shared/providers/mongodb/mongoProfileInput';
import { stripUriPassword } from '@shared/providers/mongodb/mongoUriEndpoint';
import type { ConnectionData } from '@shared/types';

/**
 * A connection as `providerProfiles.get` answers it: the configuration with no secret value, and
 * each secret's presence. A secret the fixture holds a value for is `stored`, unless `presence`
 * says otherwise.
 */
export function profileViewOf(
  connection: ConnectionData,
  presence: Partial<Record<MongoSecretField, SecretPresence>> = {}
): MongoProfileView {
  const { secrets: _values, ...profile } = toMongoProfileInput(connection);
  const { uri, password } = stripUriPassword(connection.uri);
  const has = (value: string | undefined) => (value ? 'stored' : 'none') as SecretPresence;
  return {
    id: connection.id,
    providerId: 'mongodb',
    availability: 'available',
    configRevision: connection.configRevision ?? 1,
    profile: { ...profile, native: { ...profile.native, uri } },
    secrets: {
      password: has(connection.password ?? password),
      sshPassword: has(connection.sshConfig?.password),
      x509CertificatePassphrase: has(connection.x509CertificatePassphrase),
      awsSecretAccessKey: has(connection.awsSecretAccessKey),
      awsSessionToken: has(connection.awsSessionToken),
      ...presence
    },
    sshHostKey: connection.sshConfig?.hostKey ?? null,
    serverVersion: connection.serverVersion ?? null
  };
}

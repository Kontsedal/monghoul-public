import type { ConnectionData } from '../../../connections/connectionsModel';
import { createAuthStrategy } from '../auth/createAuthStrategy';
import { assertReadableCaCertificate } from './caCertificate';

/** Validate a connection's URI, auth, SSH, and replica-set config; throws on the first problem. */
export function validateConnection(connection: ConnectionData): void {
  if (!connection.uri) {
    throw new Error('Connection URI is required');
  }

  try {
    new URL(connection.uri);
  } catch (error) {
    throw new Error(`Invalid connection URI: ${(error as Error).message}`);
  }

  const authStrategy = createAuthStrategy(connection);
  authStrategy.validate(connection);

  // Both the plain TLS path and the X.509 strategy pass this straight to the driver as
  // `tlsCAFile`, so Test Connection should name a wrong path rather than let it come back as a
  // handshake failure.
  if (connection.sslConfig?.caCertificatePath) {
    assertReadableCaCertificate(connection.sslConfig.caCertificatePath);
  }

  if (connection.sshConfig?.enabled) {
    if (!connection.sshConfig.host) {
      throw new Error('SSH host is required when SSH tunnel is enabled');
    }
    if (!connection.sshConfig.username) {
      throw new Error('SSH username is required when SSH tunnel is enabled');
    }
    if (connection.sshConfig.authMethod === 'password' && !connection.sshConfig.password) {
      throw new Error('SSH password is required for password authentication');
    }
    if (connection.sshConfig.authMethod === 'privateKey' && !connection.sshConfig.privateKeyPath) {
      throw new Error('SSH private key path is required for key-based authentication');
    }
  }

  if (connection.connectionType === 'replica-set') {
    if (!connection.replicaSetName) {
      throw new Error('Replica set name is required when connection type is replica-set');
    }
  }
}

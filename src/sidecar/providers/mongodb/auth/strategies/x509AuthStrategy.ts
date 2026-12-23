import { readFileSync } from 'node:fs';
import type { MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../../connections/connectionsModel';
import type { AuthStrategy } from '../authStrategy';

export class X509AuthStrategy implements AuthStrategy {
  getAuthMechanism(): string {
    return 'MONGODB-X509';
  }

  buildOptions(connection: ConnectionData): MongoClientOptions {
    const options: MongoClientOptions = {
      authMechanism: 'MONGODB-X509',
      authSource: '$external'
    };

    // The driver wants the cert file path, not its contents.
    if (connection.x509CertificatePath) {
      options.tlsCertificateKeyFile = connection.x509CertificatePath;
    }

    if (connection.x509CertificatePassphrase) {
      options.tlsCertificateKeyFilePassword = connection.x509CertificatePassphrase;
    }

    if (connection.sslConfig?.caCertificatePath) {
      options.tlsCAFile = connection.sslConfig.caCertificatePath;
    }

    if (connection.username) {
      options.auth = {
        username: connection.username
      };
    }

    return options;
  }

  validate(connection: ConnectionData): void {
    if (!connection.x509CertificatePath) {
      throw new Error('X.509 certificate path is required for X.509 authentication');
    }

    try {
      readFileSync(connection.x509CertificatePath);
    } catch (_error) {
      throw new Error(`X.509 certificate file not found: ${connection.x509CertificatePath}`);
    }
  }
}

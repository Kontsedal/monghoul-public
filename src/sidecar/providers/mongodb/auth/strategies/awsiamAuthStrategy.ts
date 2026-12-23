import type { MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../../connections/connectionsModel';
import type { AuthStrategy } from '../authStrategy';

/**
 * AWS IAM authentication.
 *
 * The credentials go through `AWS_CREDENTIAL_PROVIDER`, not `auth`. Driver 7 throws at
 * `parseOptions` for `auth: { username, password }` or an `AWS_SESSION_TOKEN` property under
 * MONGODB-AWS (`node_modules/mongodb/lib/connection_string.js`, 7.6.0). The provider is per client;
 * the AWS environment the driver suggests instead would be shared by every connection in this
 * process.
 *
 * With no access key id and no secret, no provider is set and the driver uses the AWS SDK's own
 * chain (environment, SSO, web identity, `~/.aws`, instance metadata), as Compass does. The access
 * key id decides between the two and is not encrypted, so on a launch that cannot open the keychain
 * a connection with an explicit key fails `validate()` rather than falling through to the machine's
 * ambient credentials.
 *
 * The driver needs the optional peer `@aws-sdk/credential-providers` on both paths: it checks for
 * the module before it checks for a provider.
 */
export class AWSIAMAuthStrategy implements AuthStrategy {
  getAuthMechanism(): string {
    return 'MONGODB-AWS';
  }

  buildOptions(connection: ConnectionData): MongoClientOptions {
    const options: MongoClientOptions = {
      authMechanism: 'MONGODB-AWS'
    };

    const credentials = awsCredentialsFrom(connection);
    // No explicit credentials: leave the driver to its own chain. Setting a provider that
    // answers with empty strings would defeat it, because `makeTempCredentials` refuses an
    // empty key with "Could not obtain temporary MONGODB-AWS credentials" rather than falling
    // back.
    if (!credentials) return options;

    options.authMechanismProperties = {
      // Called once per authentication, so it must not do work. It reads the values captured
      // when the options were built.
      AWS_CREDENTIAL_PROVIDER: async () => credentials
    };

    // `authSource` is deliberately not set. MONGODB-AWS accepts `$external` only — an explicit
    // `admin` is refused with `Invalid source 'admin' for mechanism 'MONGODB-AWS'` — and the
    // driver defaults the source to `$external` for this mechanism when nothing names one.
    return options;
  }

  validate(connection: ConnectionData): void {
    const keyId = connection.awsAccessKeyId?.trim();
    const secret = connection.awsSecretAccessKey;

    // Neither field: the machine's own credentials. Nothing to check here, and the driver
    // reports `Could not load credentials from any providers` when there are none.
    if (!keyId && !secret) return;

    if (!keyId) {
      throw new Error(
        'AWS Access Key ID is required alongside a secret access key. Clear both to use the AWS credentials on this machine.'
      );
    }
    if (!secret) {
      throw new Error(
        'AWS Secret Access Key is required alongside an access key ID. Clear both to use the AWS credentials on this machine.'
      );
    }
  }
}

/** The credential object the driver's provider contract expects, or null for "not configured". */
function awsCredentialsFrom(
  connection: Pick<ConnectionData, 'awsAccessKeyId' | 'awsSecretAccessKey' | 'awsSessionToken'>
): { accessKeyId: string; secretAccessKey: string; sessionToken?: string } | null {
  const accessKeyId = connection.awsAccessKeyId?.trim();
  const secretAccessKey = connection.awsSecretAccessKey;
  if (!accessKeyId || !secretAccessKey) return null;
  const sessionToken = connection.awsSessionToken?.trim();
  return sessionToken
    ? { accessKeyId, secretAccessKey, sessionToken }
    : { accessKeyId, secretAccessKey };
}

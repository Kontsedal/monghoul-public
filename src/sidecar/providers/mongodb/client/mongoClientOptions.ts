import type { MongoClientOptions } from 'mongodb';
import { splitUri } from '../../../../shared/providers/mongodb/mongoUriEndpoint';
import type { ConnectionData } from '../../../connections/connectionsModel';
import { APP_VERSION } from '../../../platform/version';
import { PasswordRequiredError, withSessionPassword } from '../../profile/sessionPasswords';
import { createAuthStrategy } from '../auth/createAuthStrategy';
import { type OidcClientContext, oidcMechanismProperties } from '../auth/oidc/oidcCallback';
import { uriUsesAwsMechanism, uriUsesOidcHumanFlow } from '../auth/uriCredentials';
import { assertReadableCaCertificate } from './caCertificate';

/**
 * Build the MongoDB driver options for a connection (TLS, topology, auth). `oidc` says what a
 * MONGODB-OIDC client may do: the pool and the client factory pass it (`oidcCallback.ts`).
 */
export function buildMongoClientOptions(
  connection: ConnectionData,
  oidc?: OidcClientContext
): MongoClientOptions {
  const options: MongoClientOptions = {
    appName: `Monghoul ${APP_VERSION}`
  };

  if (connection.timeout) {
    options.serverSelectionTimeoutMS = connection.timeout;
    options.socketTimeoutMS = connection.timeout;
  }

  if (connection.sslConfig?.enabled) {
    options.tls = true;

    if (connection.sslConfig.allowInvalidCertificates) {
      options.tlsAllowInvalidCertificates = true;
      options.tlsAllowInvalidHostnames = true;
    }

    // Checked before dialling: see `assertReadableCaCertificate`.
    if (connection.sslConfig.caCertificatePath) {
      assertReadableCaCertificate(connection.sslConfig.caCertificatePath);
      options.tlsCAFile = connection.sslConfig.caCertificatePath;
    }
  }

  // Connection type: direct vs replica set
  if (connection.connectionType === 'replica-set' && connection.replicaSetName) {
    options.replicaSet = connection.replicaSetName;

    if (connection.readPreference) {
      options.readPreference = connection.readPreference;
    }
  } else if (!connection.uri?.startsWith('mongodb+srv://')) {
    // For direct connections with mongodb:// URIs, set directConnection
    // to avoid unintended replica set topology discovery.
    // Not compatible with mongodb+srv:// which always uses SRV discovery.
    options.directConnection = true;
  }

  // Apply authentication strategy.
  //
  // Through `withSessionPassword`, because a connection saved with "Save password" off has no
  // password on the row and the only copy is the one the user typed this session. The URI gets it
  // in `applySessionPassword`, but that is not the credential the driver ends up using when
  // `auth` is also set — `auth` REPLACES it. This is the one chokepoint both options callers
  // (the pool and the client factory) go through.
  const authStrategy = createAuthStrategy(connection, oidc);
  const authOptions = authStrategy.buildOptions(withSessionPassword(connection));
  Object.assign(options, authOptions);

  // And then URI mode, which no strategy can answer for. See `awsOptionsForUriMode`.
  Object.assign(options, awsOptionsForUriMode(connection));
  // A pasted MONGODB-OIDC string signs in through the browser, with the default Redirect URI
  // unless the profile names one. The method is `none` in URI mode, so no strategy sees it.
  if (connection.authMethod !== 'oidc' && uriUsesOidcHumanFlow(connection.uri)) {
    options.authMechanismProperties = oidcMechanismProperties(connection, oidc);
  }

  return options;
}

/**
 * The AWS credentials a URI-mode connection carries, as driver options. URI mode forces
 * `authMethod: 'none'`, so `AWSIAMAuthStrategy` never sees a pasted MONGODB-AWS string; the driver
 * reads the mechanism from the string but refuses a username there, so `applyStoredPassword` strips
 * the userinfo and this hands the values to the credential provider:
 *
 * | in the URI Atlas gives you | where it lives once stored | where it goes here |
 * |---|---|---|
 * | the username | `connections.uri`, in the clear | `accessKeyId` |
 * | the userinfo password | encrypted `authConfig.password` | `secretAccessKey` |
 * | `AWS_SESSION_TOKEN` in `authMechanismProperties` | encrypted `authConfig.uriAwsSessionToken` | `sessionToken` |
 *
 * Returns nothing for another mechanism, or for MONGODB-AWS with no username (the driver's own
 * credential chain).
 */
function awsOptionsForUriMode(connection: ConnectionData): MongoClientOptions {
  if (!uriUsesAwsMechanism(connection.uri)) return {};

  const parts = splitUri(connection.uri);
  const userInfo = parts?.userInfo ?? '';
  if (userInfo === '') return {};

  const colon = userInfo.indexOf(':');
  const accessKeyId = decodeURIComponent(colon === -1 ? userInfo : userInfo.slice(0, colon));
  if (!accessKeyId) return {};

  // The secret is the userinfo password, which the save took out of the string. A URI the user
  // typed this minute still carries it, so read the string first and the row second.
  const inUri = colon === -1 ? '' : decodeURIComponent(userInfo.slice(colon + 1));
  const secretAccessKey = inUri || withSessionPassword(connection).password || '';
  // With no credential the driver would sign in with the AWS identity of this computer.
  if (!secretAccessKey) throw new PasswordRequiredError(connection.id);

  const sessionToken = connection.uriAwsSessionToken?.trim();
  const credentials = sessionToken
    ? { accessKeyId, secretAccessKey, sessionToken }
    : { accessKeyId, secretAccessKey };

  return { authMechanismProperties: { AWS_CREDENTIAL_PROVIDER: async () => credentials } };
}

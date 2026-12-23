/**
 * The worker target.
 *
 * A background worker builds its own `MongoClient`, and it gets only structured-cloned data. The
 * sidecar builds the target for the configuration the job read: the driver options its own
 * clients use (`buildMongoClientOptions`), the credentials as options, and a URI that holds no
 * secret. A bare URI would lose the CA file, `directConnection`, the timeouts and the X.509,
 * Kerberos and LDAP options. The tunnel opens through the runtime's client factory under the
 * job's signal, so a Cancel stops the SSH handshake and the SSH host key is verified as for every
 * other client.
 */
import { splitUri } from '@shared/providers/mongodb/mongoUriEndpoint';
import type { MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../connections/connectionsModel';
import { OidcSignInRequiredError } from '../providers/mongodb/auth/oidc/oidcErrors';
import type { OidcSignIns } from '../providers/mongodb/auth/oidc/oidcSignIns';
import {
  stripUriOptionSecrets,
  stripUriPassword,
  stripUriUserInfo
} from '../providers/mongodb/auth/uriCredentials';
import type { ClientFactory } from '../providers/mongodb/client/mongoClientFactory';
import { buildMongoClientOptions } from '../providers/mongodb/client/mongoClientOptions';
import type { WorkerTarget } from './workers/workerProtocol';

/**
 * A job's MONGODB-OIDC token must outlive the start of the job: one with less left than this is
 * refreshed first. A job that outlives its token fails with `OIDC_JOB_EXPIRED_TEXT`.
 */
export const JOB_TOKEN_MIN_VALIDITY_MS = 5 * 60_000;

/** The store's call a job's token comes from. */
export type JobTokens = Pick<OidcSignIns, 'tokenForJob'>;

/** A target and the call that closes the tunnel it may hold. */
export interface OpenedTarget {
  target: WorkerTarget;
  close(): Promise<void>;
}

/** The decoded username of a URI's userinfo, which holds no password any more. */
function uriUsername(uri: string): string {
  const raw = splitUri(uri)?.userInfo ?? '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The worker's half of a connection: `dialed` is the URI the factory resolved (the stored or
 * session password put back, the tunnel's address in place of the host). The secrets leave the
 * URI: the userinfo password goes into `auth`, `proxyPassword` and
 * `tlsCertificateKeyFilePassword` into the options of those names, and the AWS credential
 * provider, a function, becomes `aws` data that the worker turns back into a provider. The
 * MONGODB-OIDC callback, a function too, becomes the store's access token as `oidc` data: the
 * store never opens a browser for a job, and a job with no sign-in fails with the typed error.
 */
export async function nativeConfig(
  connection: ConnectionData,
  dialed: string,
  oidcTokens?: JobTokens
): Promise<WorkerTarget['nativeConfig']> {
  const options: MongoClientOptions = buildMongoClientOptions(connection);
  // A worker keeps no socket timeout: a long count, read or index build of a transfer
  // must not fail at the profile's timeout. The server selection timeout stays.
  delete options.socketTimeoutMS;

  let uri = dialed;
  const { uri: withoutPassword, password } = stripUriPassword(uri);
  if (password !== undefined) {
    // A strategy's `auth` replaces the URI's credential in the driver, so it wins here too.
    options.auth ??= { username: uriUsername(withoutPassword), password };
    uri = stripUriUserInfo(withoutPassword);
  }
  const { uri: withoutSecrets, secrets } = stripUriOptionSecrets(uri);
  uri = withoutSecrets;
  if (secrets.proxyPassword !== undefined) options.proxyPassword ??= secrets.proxyPassword;
  if (secrets.tlsCertificateKeyFilePassword !== undefined) {
    options.tlsCertificateKeyFilePassword ??= secrets.tlsCertificateKeyFilePassword;
  }

  const properties = options.authMechanismProperties;
  const provider = properties?.AWS_CREDENTIAL_PROVIDER;
  const signsIn = properties?.OIDC_HUMAN_CALLBACK !== undefined;
  if (!provider && !signsIn) return { uri, options: options as Record<string, unknown> };
  // ALLOWED_HOSTS stays: the driver checks it for the worker's callback too.
  const {
    AWS_CREDENTIAL_PROVIDER: _provider,
    OIDC_HUMAN_CALLBACK: _callback,
    ...rest
  } = properties ?? {};
  if (Object.keys(rest).length > 0) options.authMechanismProperties = rest;
  else delete options.authMechanismProperties;
  const credentials = provider ? await provider() : null;
  const token = signsIn ? await jobToken(connection, oidcTokens) : null;
  return {
    uri,
    options: options as Record<string, unknown>,
    ...(credentials
      ? {
          aws: {
            accessKeyId: credentials.accessKeyId,
            secretAccessKey: credentials.secretAccessKey,
            ...(credentials.sessionToken ? { sessionToken: credentials.sessionToken } : {})
          }
        }
      : {}),
    ...(token ? { oidc: { accessToken: token.accessToken, expiresAt: token.expiresAt } } : {})
  };
}

/** The profile's token for a job, made as fresh as the store can: never a browser sign-in. */
function jobToken(connection: ConnectionData, oidcTokens: JobTokens | undefined) {
  if (!oidcTokens) return Promise.reject(new OidcSignInRequiredError());
  return oidcTokens.tokenForJob(connection.id, JOB_TOKEN_MIN_VALIDITY_MS);
}

export class WorkerTargets {
  private readonly factory: Pick<ClientFactory, 'resolveUri'>;
  private readonly oidcTokens: JobTokens | undefined;
  /** Throws StaleProfileRevisionError when an edit ended `connection`'s configuration. */
  private readonly assertCurrent: (connection: ConnectionData) => void;

  constructor(deps: {
    factory: Pick<ClientFactory, 'resolveUri'>;
    assertCurrent: (connection: ConnectionData) => void;
    /** The runtime's MONGODB-OIDC store: a job ships its token. */
    oidc?: JobTokens;
  }) {
    this.factory = deps.factory;
    this.oidcTokens = deps.oidc;
    this.assertCurrent = deps.assertCurrent;
  }

  /**
   * The target of `connection` for the configuration it was read at. Refused when an edit ended
   * it, before the tunnel and after it; `signal` stops the SSH handshake. A failure after the
   * tunnel opened closes it.
   */
  async open(connection: ConnectionData, signal: AbortSignal): Promise<OpenedTarget> {
    signal.throwIfAborted();
    this.assertCurrent(connection);
    const { uri, close } = await this.factory.resolveUri(connection, signal);
    try {
      signal.throwIfAborted();
      this.assertCurrent(connection);
      return {
        target: {
          providerId: 'mongodb',
          connectionId: connection.id,
          configRevision: connection.configRevision ?? 0,
          nativeConfig: await nativeConfig(connection, uri, this.oidcTokens)
        },
        close
      };
    } catch (error) {
      await close().catch(() => {});
      throw error;
    }
  }
}

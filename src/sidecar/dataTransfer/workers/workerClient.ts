import { MongoClient, type MongoClientOptions, type OIDCCallbackFunction } from 'mongodb';
import type { WorkerTarget } from './workerProtocol';

/** The sign-in ended while the job ran: the sidecar refreshes it before the next job starts. */
export const OIDC_JOB_EXPIRED_TEXT = 'The sign-in expired during the job. Run the job again.';

/** The server refused the token before its expiry: the person has to sign in again. */
export const OIDC_JOB_REFUSED_TEXT =
  'The server refused the sign-in during the job. Connect to sign in again, then run the job again.';

/**
 * The worker's MONGODB-OIDC callback: it answers the one token the sidecar shipped. The driver asks
 * again only when the server refused or expired that token, and a worker cannot sign in, so the
 * second call ends the job with a sentence instead of the server's "Authentication failed.".
 */
function shippedToken(
  oidc: NonNullable<WorkerTarget['nativeConfig']['oidc']>
): OIDCCallbackFunction {
  let calls = 0;
  return async () => {
    calls++;
    if (calls === 1) return { accessToken: oidc.accessToken };
    const expired = oidc.expiresAt !== null && Date.now() >= oidc.expiresAt - 5_000;
    throw new Error(expired ? OIDC_JOB_EXPIRED_TEXT : OIDC_JOB_REFUSED_TEXT);
  };
}

/**
 * Open a client inside a background worker, from the target the sidecar built. Workers receive
 * structured-cloned data (the driver options, credentials included, and a URI with no secret), so
 * the two function-valued parts cross as data: AWS credentials as `aws` (the driver takes them only
 * through `AWS_CREDENTIAL_PROVIDER`), and an OIDC access token as `oidc`, answered by the worker's
 * `OIDC_CALLBACK`. A worker never opens a browser.
 */
export function openWorkerClient(target: WorkerTarget): MongoClient {
  const { uri, aws, oidc } = target.nativeConfig;
  const options = target.nativeConfig.options as MongoClientOptions;
  if (!aws && !oidc) return new MongoClient(uri, options);
  return new MongoClient(uri, {
    ...options,
    authMechanismProperties: {
      ...options.authMechanismProperties,
      ...(aws ? { AWS_CREDENTIAL_PROVIDER: async () => aws } : {}),
      ...(oidc ? { OIDC_CALLBACK: shippedToken(oidc) } : {})
    }
  });
}

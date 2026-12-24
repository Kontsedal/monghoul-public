import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { openWorkerClient } from '@sidecar/dataTransfer/workers/workerClient';
import { nativeConfig } from '@sidecar/dataTransfer/workerTargets';
import { AWSIAMAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/awsiamAuthStrategy';
import { buildMongoClientOptions } from '@sidecar/providers/mongodb/client/mongoClientOptions';
import { applyStoredPassword } from '@sidecar/providers/profile/sessionPasswords';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { MongoClient } from 'mongodb';

/**
 * AWS IAM authentication. Driver 7 refuses AWS credentials passed as `auth` or as
 * `AWS_SESSION_TOKEN`, so the options the app builds must keep them out, or every AWS IAM
 * connection fails at `new MongoClient`.
 *
 * ## What a container can and cannot answer here
 *
 * MONGODB-AWS is verified by the SERVER, which signs the client's payload to AWS STS. No local
 * container can complete that, so this suite deliberately stops one step short of a real login
 * and pins everything before it:
 *
 * - the options the app builds are ACCEPTED by the driver's parser,
 * - the credential provider is called, and with the credentials the app stored,
 * - the URI handed to the driver carries no credential the driver would refuse,
 * - and the request reaches the SERVER, which answers about the mechanism rather than the driver
 *   answering about the options.
 *
 * That last one is the whole test. `MongoServerError: Received authentication for mechanism
 * MONGODB-AWS which is not enabled` means the handshake left the client; `MongoAPIError` means it
 * never did. The two are one word apart in a log and opposite in meaning.
 *
 * Command monitoring cannot help here: the monitoring spec excludes `saslStart` and
 * `saslContinue` from command events, so the error is the only observable.
 */
const PORT = TEST_PORTS.MONGODB_PLAIN;
const SERVICE_UP = await isServiceUp(PORT);

const FORM_CONNECTION: ConnectionData = {
  id: 'aws-form',
  name: 'AWS form mode',
  uri: `mongodb://localhost:${PORT}/shop`,
  authMethod: 'aws-iam',
  awsAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  awsSecretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
};

/** What Atlas hands out for IAM auth: the key in the userinfo, the mechanism in the options. */
const URI_CONNECTION: ConnectionData = {
  id: 'aws-uri',
  name: 'AWS URI mode',
  uri: `mongodb://AKIAIOSFODNN7EXAMPLE@localhost:${PORT}/shop?authSource=$external&authMechanism=MONGODB-AWS`,
  // URI mode forces `none`: the mechanism is named in the string, so no strategy sees it.
  authMethod: 'none',
  // The save took the secret out of the userinfo and into the encrypted field.
  password: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
};

/** The shape the driver's `AWS_CREDENTIAL_PROVIDER` contract returns. */
type AwsCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

/** Read the provider out of built options and call it, the way the driver would. */
function providerOf(connection: ConnectionData): () => Promise<AwsCredentials> {
  const options = buildMongoClientOptions(connection);
  const provider = (options.authMechanismProperties as Record<string, unknown> | undefined)?.[
    'AWS_CREDENTIAL_PROVIDER'
  ];
  expect(typeof provider).toBe('function');
  return provider as () => Promise<AwsCredentials>;
}

async function callProvider(connection: ConnectionData): Promise<AwsCredentials> {
  return providerOf(connection)();
}

describe('AWS IAM authentication', () => {
  describe('form mode, the three fields', () => {
    it('builds options the driver accepts', () => {
      const options = buildMongoClientOptions(FORM_CONNECTION);
      expect(options.authMechanism).toBe('MONGODB-AWS');
      // The two shapes driver 7 refuses, neither of which may come back.
      expect(options.auth).toBeUndefined();
      expect(options.authMechanismProperties?.['AWS_SESSION_TOKEN']).toBeUndefined();
      // The parser is the thing that regressed, so it is asserted rather than assumed.
      expect(() => new MongoClient(FORM_CONNECTION.uri, options)).not.toThrow();
    });

    it('hands the stored credentials to the provider', async () => {
      expect(await callProvider(FORM_CONNECTION)).toEqual({
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
      });
    });

    it('includes a session token only when one is stored', async () => {
      const temporary = { ...FORM_CONNECTION, awsSessionToken: 'FwoGZXIvYXdzEExample' };
      expect(await callProvider(temporary)).toMatchObject({ sessionToken: 'FwoGZXIvYXdzEExample' });
    });

    it('never sends an authSource, which this mechanism refuses', () => {
      // `Invalid source 'admin' for mechanism 'MONGODB-AWS'` is a construction-time throw, and
      // `admin` is this app's own default authSource. The URI builder writes that option for the
      // password mechanisms only, and the strategy adds none, so the driver defaults to
      // `$external`.
      const options = buildMongoClientOptions(FORM_CONNECTION);
      expect(options.authSource).toBeUndefined();
      const client = new MongoClient(FORM_CONNECTION.uri, options);
      expect(client.options.credentials?.source).toBe('$external');
    });
  });

  describe('blank fields mean the credentials on this machine', () => {
    const ambient: ConnectionData = {
      ...FORM_CONNECTION,
      awsAccessKeyId: '',
      awsSecretAccessKey: ''
    };

    it('sets no provider, so the driver uses its own chain', () => {
      const options = buildMongoClientOptions(ambient);
      expect(options.authMechanism).toBe('MONGODB-AWS');
      expect(options.authMechanismProperties?.['AWS_CREDENTIAL_PROVIDER']).toBeUndefined();
    });

    it('passes validation, where one field alone does not', () => {
      const strategy = new AWSIAMAuthStrategy();
      expect(() => strategy.validate(ambient)).not.toThrow();
      // A key with no secret must NOT fall through to ambient credentials: that would
      // authenticate as an identity the user did not choose. The access key ID is not an
      // encrypted field, so it survives a launch that cannot read the keychain and this guard
      // still fires there.
      expect(() => strategy.validate({ ...ambient, awsAccessKeyId: 'AKIA' })).toThrow(
        /Secret Access Key is required/
      );
      expect(() => strategy.validate({ ...ambient, awsSecretAccessKey: 'shh' })).toThrow(
        /Access Key ID is required/
      );
    });
  });

  describe('URI mode, the string Atlas hands out', () => {
    it('takes the userinfo out of the URI the driver is given', () => {
      // The driver refuses a username under this mechanism, so the credential cannot ride in the
      // string. The access key is not lost: it goes to the provider below.
      const uri = applyStoredPassword(URI_CONNECTION);
      expect(uri).toBe(
        `mongodb://localhost:${PORT}/shop?authSource=$external&authMechanism=MONGODB-AWS`
      );
      expect(uri).not.toContain('AKIA');
    });

    it('reads the key from the string and the secret from the row', async () => {
      expect(await callProvider(URI_CONNECTION)).toEqual({
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
      });
    });

    it('keeps the session token out of the URI and in the provider', async () => {
      const temporary = { ...URI_CONNECTION, uriAwsSessionToken: 'FwoGZXIvYXdzEExample' };
      // `AWS_SESSION_TOKEN cannot be provided when using MONGODB-AWS`, so the reinjection has to
      // decline for this one mechanism even though `authMechanism` is its owning option.
      expect(applyStoredPassword(temporary)).not.toContain('AWS_SESSION_TOKEN');
      expect(await callProvider(temporary)).toMatchObject({
        sessionToken: 'FwoGZXIvYXdzEExample'
      });
    });

    it('produces a URI and options the driver accepts together', () => {
      const uri = applyStoredPassword(URI_CONNECTION);
      const options = buildMongoClientOptions(URI_CONNECTION);
      expect(() => new MongoClient(uri, options)).not.toThrow();
    });
  });

  describe('the four background workers', () => {
    /** The worker's half of a connection, as `WorkerTargets.open` builds it. */
    const config = (connection: ConnectionData) =>
      nativeConfig(connection, applyStoredPassword(connection));

    it('sends credentials as data for both connection shapes', async () => {
      const expected = {
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
      };
      expect((await config(FORM_CONNECTION)).aws).toEqual(expected);
      expect((await config(URI_CONNECTION)).aws).toEqual(expected);
      expect((await config({ ...FORM_CONNECTION, awsAccessKeyId: '' })).aws).toBeUndefined();
    });

    it('keeps a session token, and a form profile keeps its mechanism in the worker', async () => {
      const temporary = { ...URI_CONNECTION, uriAwsSessionToken: 'FwoGZXIvYXdzEExample' };
      expect((await config(temporary)).aws?.sessionToken).toBe('FwoGZXIvYXdzEExample');
      const native = structuredClone(await config(FORM_CONNECTION));
      const client = openWorkerClient({
        providerId: 'mongodb',
        connectionId: 'aws-form',
        configRevision: 1,
        nativeConfig: native
      });
      const credentials = (client.options as unknown as { credentials?: { mechanism?: string } })
        .credentials;
      expect(credentials?.mechanism).toBe('MONGODB-AWS');
    });

    it('sends no function and no credential in the URI, and the worker rebuilds the provider', async () => {
      const native = await config(URI_CONNECTION);
      const cloned = structuredClone(native);
      expect(cloned.uri).not.toContain('wJalrXUtnFEMI');
      expect(cloned.options['authMechanismProperties']).toBeUndefined();
      const target = {
        providerId: 'mongodb' as const,
        connectionId: 'aws',
        configRevision: 1,
        nativeConfig: cloned
      };
      const client = openWorkerClient(target);
      // The provider the worker rebuilt answers the credentials the target carried.
      const provider = (
        client.options as unknown as {
          credentials?: {
            mechanismProperties?: { AWS_CREDENTIAL_PROVIDER?: () => Promise<unknown> };
          };
        }
      ).credentials?.mechanismProperties?.AWS_CREDENTIAL_PROVIDER;
      expect(await provider?.()).toEqual(native.aws);
    });
  });

  describe.skipIf(!SERVICE_UP)('against a real server', () => {
    /**
     * The handshake has to LEAVE the client. A container cannot finish it — the server verifies
     * the signed payload with AWS STS — so the assertion is about which side answers.
     */
    it('reaches the server, which answers about the mechanism', async () => {
      let calls = 0;
      const options = buildMongoClientOptions(FORM_CONNECTION);
      const provider = providerOf(FORM_CONNECTION);
      const client = new MongoClient(FORM_CONNECTION.uri, {
        ...options,
        authMechanismProperties: {
          AWS_CREDENTIAL_PROVIDER: async () => {
            calls++;
            return provider();
          }
        },
        serverSelectionTimeoutMS: 5000
      });

      let error: Error | undefined;
      try {
        await client.db('shop').command({ ping: 1 });
      } catch (e) {
        error = e as Error;
      } finally {
        await client.close().catch(() => {});
      }

      expect(error).toBeDefined();
      // The SERVER's answer, not the driver's. `MongoAPIError` here would mean the options were
      // refused before the wire, which is the defect this suite exists for.
      expect(error?.constructor.name).toBe('MongoServerError');
      expect(error?.message).toContain('MONGODB-AWS');
      expect(calls).toBe(1);
    }, 20000);
  });
});

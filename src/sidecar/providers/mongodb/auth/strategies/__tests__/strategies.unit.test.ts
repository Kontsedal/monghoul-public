import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { AWSIAMAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/awsiamAuthStrategy';
import { KerberosAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/kerberosAuthStrategy';
import { LDAPAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/ldapAuthStrategy';
import { NoAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/noAuthStrategy';
import { ScramAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/scramAuthStrategy';
import { UsernamePasswordAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/usernamePasswordAuthStrategy';
import { MongoClient } from 'mongodb';

function makeConnection(overrides: Partial<ConnectionData> = {}): ConnectionData {
  return {
    id: 'test',
    name: 'Test',
    uri: 'mongodb://localhost:27017',
    databases: [],
    ...overrides
  } as ConnectionData;
}

describe('NoAuthStrategy', () => {
  const strategy = new NoAuthStrategy();

  it('returns undefined auth mechanism', () => {
    expect(strategy.getAuthMechanism()).toBeUndefined();
  });

  it('builds empty options', () => {
    expect(strategy.buildOptions(makeConnection())).toEqual({});
  });

  it('validate does not throw', () => {
    expect(() => strategy.validate(makeConnection())).not.toThrow();
  });
});

describe('ScramAuthStrategy', () => {
  describe('SCRAM-SHA-256 (default)', () => {
    const strategy = new ScramAuthStrategy();

    it('returns SCRAM-SHA-256 mechanism', () => {
      expect(strategy.getAuthMechanism()).toBe('SCRAM-SHA-256');
    });

    it('builds options with auth credentials', () => {
      const conn = makeConnection({ username: 'admin', password: 'secret', authSource: 'admin' });
      const opts = strategy.buildOptions(conn);
      expect(opts.authMechanism).toBe('SCRAM-SHA-256');
      expect(opts.auth).toEqual({ username: 'admin', password: 'secret' });
      expect(opts.authSource).toBe('admin');
    });

    /**
     * `auth` REPLACES the URI's credential rather than adding to it: the driver's
     * `MongoCredentials.merge` keeps `options.password` even when it is `''`. An empty one built
     * from an absent row value would override the password a `savePassword: false` connection
     * carries in its URI, and the server would answer `AuthenticationFailed` for a good one.
     */
    it('sets no auth at all when no password is provided', () => {
      const conn = makeConnection({ username: 'admin' });
      const opts = strategy.buildOptions(conn);
      expect(opts.auth).toBeUndefined();
    });

    it('does not set auth when username is missing', () => {
      const opts = strategy.buildOptions(makeConnection());
      expect(opts.auth).toBeUndefined();
    });

    it('does not set authSource when not provided', () => {
      const opts = strategy.buildOptions(makeConnection({ username: 'u', password: 'p' }));
      expect(opts.authSource).toBeUndefined();
    });

    it('validate throws without username', () => {
      expect(() => strategy.validate(makeConnection({ password: 'p' }))).toThrow(
        'Username is required'
      );
    });

    it('validate throws without password', () => {
      expect(() => strategy.validate(makeConnection({ username: 'u' }))).toThrow(
        'Password is required'
      );
    });

    it('validate passes with both credentials', () => {
      expect(() =>
        strategy.validate(makeConnection({ username: 'u', password: 'p' }))
      ).not.toThrow();
    });
  });

  describe('SCRAM-SHA-1', () => {
    const strategy = new ScramAuthStrategy('SCRAM-SHA-1');

    it('returns SCRAM-SHA-1 mechanism', () => {
      expect(strategy.getAuthMechanism()).toBe('SCRAM-SHA-1');
    });

    it('builds options with SCRAM-SHA-1 mechanism', () => {
      const conn = makeConnection({ username: 'u', password: 'p' });
      const opts = strategy.buildOptions(conn);
      expect(opts.authMechanism).toBe('SCRAM-SHA-1');
    });
  });
});

describe('UsernamePasswordAuthStrategy', () => {
  const strategy = new UsernamePasswordAuthStrategy();

  it('returns undefined auth mechanism (driver auto-negotiates)', () => {
    expect(strategy.getAuthMechanism()).toBeUndefined();
  });

  it('builds options with credentials', () => {
    const conn = makeConnection({ username: 'user', password: 'pass', authSource: 'mydb' });
    const opts = strategy.buildOptions(conn);
    expect(opts.authMechanism).toBeUndefined();
    expect(opts.auth).toEqual({ username: 'user', password: 'pass' });
    expect(opts.authSource).toBe('mydb');
  });

  /** Same reason as the SCRAM case above: an empty `auth` password silently wins over the URI. */
  it('sets no auth at all when no password is provided', () => {
    const conn = makeConnection({ username: 'user' });
    const opts = strategy.buildOptions(conn);
    expect(opts.auth).toBeUndefined();
  });

  it('validate throws without username', () => {
    expect(() => strategy.validate(makeConnection())).toThrow('Username is required');
  });

  it('validate passes with username', () => {
    expect(() => strategy.validate(makeConnection({ username: 'u' }))).not.toThrow();
  });
});

describe('LDAPAuthStrategy', () => {
  const strategy = new LDAPAuthStrategy();

  it('returns PLAIN auth mechanism', () => {
    expect(strategy.getAuthMechanism()).toBe('PLAIN');
  });

  it('builds options with PLAIN mechanism and $external source', () => {
    const conn = makeConnection({ ldapUsername: 'user@example.com', password: 'pass' });
    const opts = strategy.buildOptions(conn);
    expect(opts.authMechanism).toBe('PLAIN');
    expect(opts.authSource).toBe('$external');
    expect(opts.auth).toEqual({ username: 'user@example.com', password: 'pass' });
  });

  it('falls back to username when ldapUsername is not set', () => {
    const conn = makeConnection({ username: 'fallback-user', password: 'p' });
    const opts = strategy.buildOptions(conn);
    expect(opts.auth!.username).toBe('fallback-user');
  });

  it('prefers ldapUsername over username', () => {
    const conn = makeConnection({
      username: 'regular',
      ldapUsername: 'ldap-user',
      password: 'p'
    });
    const opts = strategy.buildOptions(conn);
    expect(opts.auth!.username).toBe('ldap-user');
  });

  it('validate throws without ldapUsername and username', () => {
    expect(() => strategy.validate(makeConnection({ password: 'p' }))).toThrow(
      'LDAP username is required'
    );
  });

  it('validate throws without password', () => {
    expect(() => strategy.validate(makeConnection({ ldapUsername: 'u' }))).toThrow(
      'Password is required'
    );
  });

  it('validate passes with ldapUsername and password', () => {
    expect(() =>
      strategy.validate(makeConnection({ ldapUsername: 'u', password: 'p' }))
    ).not.toThrow();
  });

  it('validate passes with username fallback and password', () => {
    expect(() => strategy.validate(makeConnection({ username: 'u', password: 'p' }))).not.toThrow();
  });
});

describe('KerberosAuthStrategy', () => {
  const strategy = new KerberosAuthStrategy();

  it('returns GSSAPI auth mechanism', () => {
    expect(strategy.getAuthMechanism()).toBe('GSSAPI');
  });

  it('builds options with GSSAPI mechanism and $external source', () => {
    const conn = makeConnection({ username: 'user@EXAMPLE.COM' });
    const opts = strategy.buildOptions(conn);
    expect(opts.authMechanism).toBe('GSSAPI');
    expect(opts.authSource).toBe('$external');
    expect(opts.auth?.username).toBe('user@EXAMPLE.COM');
  });

  it('uses default service name "mongodb"', () => {
    const conn = makeConnection({ username: 'u' });
    const opts = strategy.buildOptions(conn);
    expect(opts.authMechanismProperties?.SERVICE_NAME).toBe('mongodb');
  });

  it('uses custom kerberos service name', () => {
    const conn = makeConnection({
      username: 'u',
      kerberosServiceName: 'mongosvc'
    } as any);
    const opts = strategy.buildOptions(conn);
    expect(opts.authMechanismProperties?.SERVICE_NAME).toBe('mongosvc');
  });

  it('sets CANONICALIZE_HOST_NAME when credential cache is provided', () => {
    const conn = makeConnection({
      username: 'u',
      kerberosCredentialCache: '/tmp/krb5cc_1000'
    } as any);
    const opts = strategy.buildOptions(conn);
    // `true` is the driver's `GSSAPICanonicalizationValue.on`. The STRING 'true' is not recognised
    // by the driver, which silently downgrades it to CNAME-only canonicalization.
    expect(opts.authMechanismProperties?.CANONICALIZE_HOST_NAME).toBe(true);
  });

  it('validate throws without username', () => {
    expect(() => strategy.validate(makeConnection())).toThrow(
      'Username (Kerberos principal) is required'
    );
  });

  it('validate passes with username', () => {
    expect(() => strategy.validate(makeConnection({ username: 'user@REALM' }))).not.toThrow();
  });
});

/** The driver's own `AWS_CREDENTIAL_PROVIDER` contract, named so the casts below stay readable. */
type AwsProvider = () => Promise<{
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}>;

describe('AWSIAMAuthStrategy', () => {
  const strategy = new AWSIAMAuthStrategy();

  it('returns MONGODB-AWS auth mechanism', () => {
    expect(strategy.getAuthMechanism()).toBe('MONGODB-AWS');
  });

  /**
   * Driver 7 refuses `auth.username`, `auth.password` and `AWS_SESSION_TOKEN` under MONGODB-AWS,
   * at `parseOptions`, before any network call. So these cases construct a `MongoClient`:
   * asserting on an options OBJECT only checks what the author believed the library takes. The
   * end-to-end half lives in `tests/integration/auth/awsIam.integration.test.ts`.
   */
  it('sends the credentials through a provider, in a shape the driver accepts', async () => {
    const conn = makeConnection({
      awsAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      awsSecretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
    } as any);
    const opts = strategy.buildOptions(conn);
    expect(opts.authMechanism).toBe('MONGODB-AWS');
    // The two shapes driver 7 throws on.
    expect(opts.auth).toBeUndefined();
    expect(opts.authMechanismProperties?.['AWS_SESSION_TOKEN']).toBeUndefined();
    expect(() => new MongoClient('mongodb://host:27017', opts)).not.toThrow();

    const provider = opts.authMechanismProperties?.['AWS_CREDENTIAL_PROVIDER'] as AwsProvider;
    expect(await provider()).toEqual({
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
    });
  });

  it('gives the provider a session token when one is stored', async () => {
    const conn = makeConnection({
      awsAccessKeyId: 'AKID',
      awsSecretAccessKey: 'SECRET',
      awsSessionToken: 'SESSION_TOKEN'
    } as any);
    const provider = strategy.buildOptions(conn).authMechanismProperties?.[
      'AWS_CREDENTIAL_PROVIDER'
    ] as AwsProvider;
    expect(await provider()).toMatchObject({ sessionToken: 'SESSION_TOKEN' });
  });

  it('omits the session token when none is stored', async () => {
    const conn = makeConnection({
      awsAccessKeyId: 'AKID',
      awsSecretAccessKey: 'SECRET'
    } as any);
    const provider = strategy.buildOptions(conn).authMechanismProperties?.[
      'AWS_CREDENTIAL_PROVIDER'
    ] as AwsProvider;
    expect(Object.keys(await provider())).toEqual(['accessKeyId', 'secretAccessKey']);
  });

  it('sets no provider when neither key field is filled, so the AWS SDK chain is used', () => {
    const conn = makeConnection({ awsAccessKeyId: '', awsSecretAccessKey: '' } as any);
    const opts = strategy.buildOptions(conn);
    expect(opts.authMechanism).toBe('MONGODB-AWS');
    expect(opts.authMechanismProperties?.['AWS_CREDENTIAL_PROVIDER']).toBeUndefined();
    expect(() => new MongoClient('mongodb://host:27017', opts)).not.toThrow();
  });

  it('accepts a connection with neither field, which means the machine credentials', () => {
    expect(() =>
      strategy.validate(makeConnection({ awsAccessKeyId: '', awsSecretAccessKey: '' } as any))
    ).not.toThrow();
  });

  it('validate throws without access key', () => {
    expect(() =>
      strategy.validate(makeConnection({ awsSecretAccessKey: 'SECRET' } as any))
    ).toThrow('AWS Access Key ID is required');
  });

  it('validate throws without secret key', () => {
    expect(() => strategy.validate(makeConnection({ awsAccessKeyId: 'AKID' } as any))).toThrow(
      'AWS Secret Access Key is required'
    );
  });

  it('validate passes with both keys', () => {
    expect(() =>
      strategy.validate(
        makeConnection({
          awsAccessKeyId: 'AKID',
          awsSecretAccessKey: 'SECRET'
        } as any)
      )
    ).not.toThrow();
  });
});

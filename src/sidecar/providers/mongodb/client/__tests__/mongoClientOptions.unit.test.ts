import { afterEach, describe, expect, it } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { buildMongoClientOptions } from '@sidecar/providers/mongodb/client/mongoClientOptions';
import {
  __clearSessionPasswordsForTests,
  setSessionPassword
} from '@sidecar/providers/profile/sessionPasswords';

function makeConnection(overrides: Partial<ConnectionData> = {}): ConnectionData {
  return {
    id: 'test',
    name: 'Test',
    uri: 'mongodb://localhost:27017',
    databases: [],
    ...overrides
  } as ConnectionData;
}

describe('mongoClientOptions', () => {
  it('always sets appName starting with Monghoul', () => {
    const opts = buildMongoClientOptions(makeConnection());
    expect(opts.appName).toStartWith('Monghoul');
  });

  it('sets timeout options when connection has timeout', () => {
    const opts = buildMongoClientOptions(makeConnection({ timeout: 5000 }));
    expect(opts.serverSelectionTimeoutMS).toBe(5000);
    expect(opts.socketTimeoutMS).toBe(5000);
  });

  it('does not set timeout when not specified', () => {
    const opts = buildMongoClientOptions(makeConnection());
    expect(opts.serverSelectionTimeoutMS).toBeUndefined();
    expect(opts.socketTimeoutMS).toBeUndefined();
  });

  it('enables TLS when sslConfig is enabled', () => {
    const opts = buildMongoClientOptions(
      makeConnection({
        sslConfig: { enabled: true, allowInvalidCertificates: false }
      })
    );
    expect(opts.tls).toBe(true);
  });

  it('allows invalid certs when configured', () => {
    const opts = buildMongoClientOptions(
      makeConnection({
        sslConfig: { enabled: true, allowInvalidCertificates: true }
      })
    );
    expect(opts.tlsAllowInvalidCertificates).toBe(true);
    expect(opts.tlsAllowInvalidHostnames).toBe(true);
  });

  it('sets CA file when the path is readable', () => {
    const caPath = join(tmpdir(), `monghoul-ca-${crypto.randomUUID()}.pem`);
    writeFileSync(caPath, '-----BEGIN CERTIFICATE-----');
    try {
      const opts = buildMongoClientOptions(
        makeConnection({
          sslConfig: { enabled: true, allowInvalidCertificates: false, caCertificatePath: caPath }
        })
      );
      expect(opts.tlsCAFile).toBe(caPath);
    } finally {
      rmSync(caPath, { force: true });
    }
  });

  /**
   * The CA path is checked up front. An assignment cannot throw, so a try/catch around it would
   * never fire, and a bad path would surface later as an opaque driver TLS error naming neither the
   * file nor the setting.
   */
  it('names an unreadable CA file rather than handing the path to the driver', () => {
    const missing = join(tmpdir(), `monghoul-ca-missing-${crypto.randomUUID()}.pem`);

    expect(() =>
      buildMongoClientOptions(
        makeConnection({
          sslConfig: { enabled: true, allowInvalidCertificates: false, caCertificatePath: missing }
        })
      )
    ).toThrow(/CA certificate file not found or not readable/);
  });

  it('does not set TLS options when ssl is disabled', () => {
    const opts = buildMongoClientOptions(
      makeConnection({
        sslConfig: { enabled: false, allowInvalidCertificates: false }
      })
    );
    expect(opts.tls).toBeUndefined();
  });

  it('sets directConnection for standard mongodb:// URI', () => {
    const opts = buildMongoClientOptions(makeConnection());
    expect(opts.directConnection).toBe(true);
  });

  it('does not set directConnection for mongodb+srv:// URI', () => {
    const opts = buildMongoClientOptions(
      makeConnection({ uri: 'mongodb+srv://cluster.example.com' })
    );
    expect(opts.directConnection).toBeUndefined();
  });

  it('sets replicaSet for replica-set connection type', () => {
    const opts = buildMongoClientOptions(
      makeConnection({
        connectionType: 'replica-set',
        replicaSetName: 'rs0'
      })
    );
    expect(opts.replicaSet).toBe('rs0');
    expect(opts.directConnection).toBeUndefined();
  });

  it('sets readPreference for replica-set connection', () => {
    const opts = buildMongoClientOptions(
      makeConnection({
        connectionType: 'replica-set',
        replicaSetName: 'rs0',
        readPreference: 'secondaryPreferred'
      })
    );
    expect(opts.readPreference).toBe('secondaryPreferred');
  });

  it('does not set replicaSet without replicaSetName', () => {
    const opts = buildMongoClientOptions(makeConnection({ connectionType: 'replica-set' }));
    expect(opts.replicaSet).toBeUndefined();
  });

  it('applies SCRAM auth options', () => {
    const opts = buildMongoClientOptions(
      makeConnection({
        authMethod: 'scram-sha-256',
        username: 'admin',
        password: 'secret',
        authSource: 'admin'
      })
    );
    expect(opts.authMechanism).toBe('SCRAM-SHA-256');
    expect(opts.auth).toEqual({ username: 'admin', password: 'secret' });
    expect(opts.authSource).toBe('admin');
  });

  it('applies no auth options for "none" authMethod', () => {
    const opts = buildMongoClientOptions(makeConnection({ authMethod: 'none' }));
    expect(opts.authMechanism).toBeUndefined();
    expect(opts.auth).toBeUndefined();
  });

  /**
   * A connection saved with "Save password" off has a username on the row and no password, and
   * carries its credential in the URI instead, put there by `applySessionPassword`.
   *
   * `auth` is not additive: the driver's `MongoCredentials.merge` keeps `options.password` even
   * when it is `''`. An empty one built from the absent row value would REPLACE the right password
   * in the URI, the server would answer `AuthenticationFailed`, and `connect` would read that as a
   * rejected password and re-prompt.
   */
  describe('a password the connection does not store', () => {
    afterEach(() => {
      __clearSessionPasswordsForTests();
    });

    const withheld = () =>
      makeConnection({
        id: 'no-stored-password',
        uri: 'mongodb://alice@localhost:27017',
        authMethod: 'username-password',
        username: 'alice'
      });

    it('sends the password held for the session', () => {
      setSessionPassword('no-stored-password', 's3cret');
      const opts = buildMongoClientOptions(withheld());
      expect(opts.auth).toEqual({ username: 'alice', password: 's3cret' });
    });

    it('sends no auth at all when nothing is held, rather than an empty password', () => {
      // Nothing held is not the same as "the password is empty": leaving `auth` out is what lets
      // whatever credential the URI carries reach the driver intact.
      const opts = buildMongoClientOptions(withheld());
      expect(opts.auth).toBeUndefined();
    });

    it('holds per connection, so another one’s password is not borrowed', () => {
      setSessionPassword('someone-else', 's3cret');
      const opts = buildMongoClientOptions(withheld());
      expect(opts.auth).toBeUndefined();
    });

    it('leaves a stored password alone', () => {
      setSessionPassword('stores-it', 'session-value');
      const opts = buildMongoClientOptions(
        makeConnection({
          id: 'stores-it',
          authMethod: 'username-password',
          username: 'alice',
          password: 'on-the-row'
        })
      );
      expect(opts.auth).toEqual({ username: 'alice', password: 'on-the-row' });
    });
  });
});

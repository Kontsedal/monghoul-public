import { afterEach, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { buildMongoClientOptions } from '@sidecar/providers/mongodb/client/mongoClientOptions';
import {
  __clearSessionPasswordsForTests,
  applyStoredPassword,
  needsPassword,
  PasswordRequiredError,
  setSessionPassword,
  withSessionPassword
} from '@sidecar/providers/profile/sessionPasswords';

/**
 * The pair that decides whether a credential reaches the driver, on every path that opens a
 * client: the pool, the one-shot factory, and the four `workerData` call sites in
 * `dataTransfer/`. A wrong answer is either a connection that cannot authenticate or a password
 * sent to a host it was never issued for, so the whole truth table is pinned.
 *
 * Since 1.12.0 no stored URI carries a credential, so this runs for every authenticated
 * connection.
 */

const conn = (over: Partial<ConnectionData> = {}): ConnectionData =>
  ({
    id: 'c1',
    name: 'c1',
    uri: 'mongodb://app@localhost:27017',
    databases: [],
    ...over
  }) as ConnectionData;

afterEach(() => __clearSessionPasswordsForTests());

describe('applyStoredPassword', () => {
  describe('the row is the first source', () => {
    it('injects the stored password', () => {
      expect(applyStoredPassword(conn({ password: 'hunter2' }))).toBe(
        'mongodb://app:hunter2@localhost:27017'
      );
    });

    it('percent-encodes it, so a reserved character cannot break the URI', () => {
      expect(applyStoredPassword(conn({ password: 'p@ss:w/rd' }))).toBe(
        'mongodb://app:p%40ss%3Aw%2Frd@localhost:27017'
      );
    });

    it('prefers the row over a session entry, because the row is what the user saved', () => {
      setSessionPassword('c1', 'from-session');
      expect(applyStoredPassword(conn({ password: 'from-row' }))).toContain('from-row');
    });
  });

  describe('the session is the fallback', () => {
    it('is used when the row has none', () => {
      setSessionPassword('c1', 'typed-this-launch');
      expect(applyStoredPassword(conn())).toBe('mongodb://app:typed-this-launch@localhost:27017');
    });

    it('is used when the row has an EMPTY password, which is what an unreadable one reads as', () => {
      // The degraded and mismatched key states hand the caller `''`. Falling through to the
      // session entry is what lets the prompt recover such a connection.
      setSessionPassword('c1', 'typed-this-launch');
      expect(applyStoredPassword(conn({ password: '' }))).toContain('typed-this-launch');
    });
  });

  describe('no password anywhere', () => {
    it('raises PasswordRequiredError, which is what the renderer prompts on', () => {
      expect(() => applyStoredPassword(conn())).toThrow(PasswordRequiredError);
    });

    it('names the connection, so the prompt knows which one to ask about', () => {
      try {
        applyStoredPassword(conn({ id: 'which-one' }));
        throw new Error('expected it to throw');
      } catch (error) {
        expect((error as PasswordRequiredError).connectionId).toBe('which-one');
      }
    });
  });

  describe('URIs that need no injection at all', () => {
    // `uriNeedsPassword` is structural: a username and no credential. Everything else is left
    // exactly as stored, and must be, because these are the auth methods that carry no password.
    const untouched = [
      ['no username at all', 'mongodb://localhost:27017'],
      ['a credential already present', 'mongodb://app:already@localhost:27017'],
      ['an X.509 style URI', 'mongodb://localhost:27017/?authMechanism=MONGODB-X509'],
      ['a seed list with no user', 'mongodb://a:27017,b:27017/db'],
      ['not a URI at all', 'nonsense']
    ] as const;

    for (const [name, uri] of untouched) {
      it(`leaves ${name} alone, even with a password available`, () => {
        setSessionPassword('c1', 'unused');
        expect(applyStoredPassword(conn({ uri, password: 'unused' }))).toBe(uri);
      });
    }
  });

  describe('the shapes that decide where the password goes', () => {
    it('keeps the database and the options', () => {
      const uri = 'mongodb://app@localhost:27017/shop?retryWrites=true&authSource=admin';
      expect(applyStoredPassword(conn({ uri, password: 'pw' }))).toBe(
        'mongodb://app:pw@localhost:27017/shop?retryWrites=true&authSource=admin'
      );
    });

    it('handles SRV, where there is no port', () => {
      const uri = 'mongodb+srv://app@cluster0.ab12c.mongodb.net/';
      expect(applyStoredPassword(conn({ uri, password: 'pw' }))).toBe(
        'mongodb+srv://app:pw@cluster0.ab12c.mongodb.net/'
      );
    });

    it('handles a seed list, injecting once ahead of every host', () => {
      const uri = 'mongodb://app@a.example:27017,b.example:27017/db';
      expect(applyStoredPassword(conn({ uri, password: 'pw' }))).toBe(
        'mongodb://app:pw@a.example:27017,b.example:27017/db'
      );
    });

    it('is not fooled by an @ in the options', () => {
      // The authority ends at the first `/`, `?` or `#`, so an `@` after that is not a separator.
      const uri = 'mongodb://app@localhost:27017/db?appName=me@host';
      expect(applyStoredPassword(conn({ uri, password: 'pw' }))).toBe(
        'mongodb://app:pw@localhost:27017/db?appName=me@host'
      );
    });

    it('round-trips a password that itself contains an @', () => {
      expect(applyStoredPassword(conn({ password: 'a@b' }))).toBe(
        'mongodb://app:a%40b@localhost:27017'
      );
    });
  });

  /**
   * The passwords a URI carried as an OPTION go back outside every branch above, because
   * `uriNeedsPassword` cannot see them: it reads the userinfo section. A connection that names no
   * user has none of that section and still has a proxy to authenticate to.
   */
  describe('the options a URI carried', () => {
    const proxied = 'mongodb://localhost:27017/?proxyHost=socks.example&proxyUsername=u';

    it('writes the proxy password back for a URI with no user at all', () => {
      expect(applyStoredPassword(conn({ uri: proxied, proxyPassword: 'hunter2' }))).toBe(
        `${proxied}&proxyPassword=hunter2`
      );
    });

    it('writes it back alongside the userinfo password, not instead of it', () => {
      const uri = 'mongodb://app@localhost:27017/?proxyHost=socks.example';
      expect(applyStoredPassword(conn({ uri, password: 'db-pw', proxyPassword: 'proxy-pw' }))).toBe(
        'mongodb://app:db-pw@localhost:27017/?proxyHost=socks.example&proxyPassword=proxy-pw'
      );
    });

    it('writes nothing once the proxy has left the URI', () => {
      // The driver refuses `proxyPassword` with no `proxyHost`, so this is the difference between
      // a connection that works without its proxy and one that cannot be parsed at all.
      const uri = 'mongodb://app@localhost:27017';
      expect(applyStoredPassword(conn({ uri, password: 'pw', proxyPassword: 'stale' }))).toBe(
        'mongodb://app:pw@localhost:27017'
      );
    });

    it('leaves a connection that has none of them untouched', () => {
      expect(applyStoredPassword(conn({ uri: proxied }))).toBe(proxied);
    });
  });
});

describe('needsPassword', () => {
  // The structural check alone is not enough: a stored URI reads `mongodb://user@host` whether
  // the password is in the row, in the session, or nowhere.
  const cases: Array<[string, Partial<ConnectionData>, boolean, string | undefined]> = [
    ['a stored password satisfies it', { password: 'pw' }, false, undefined],
    ['a session password satisfies it', {}, false, 'pw'],
    ['neither means it needs one', {}, true, undefined],
    ['an empty stored password does not satisfy it', { password: '' }, true, undefined],
    ['an empty stored password falls back to the session', { password: '' }, false, 'pw'],
    [
      'a URI with no username never needs one',
      { uri: 'mongodb://localhost:27017' },
      false,
      undefined
    ],
    [
      'a URI that already carries one never needs one',
      { uri: 'mongodb://app:pw@localhost:27017' },
      false,
      undefined
    ]
  ];

  for (const [name, over, expected, session] of cases) {
    it(name, () => {
      if (session !== undefined) setSessionPassword('c1', session);
      expect(needsPassword(conn(over))).toBe(expected);
    });
  }
});

describe('withSessionPassword', () => {
  // The driver OPTIONS are the second place a credential has to arrive, because `auth` REPLACES
  // the URI's credential rather than adding to it.
  it('leaves a connection that already has a password alone', () => {
    const c = conn({ password: 'from-row' });
    expect(withSessionPassword(c)).toBe(c);
  });

  it('fills one in from the session', () => {
    setSessionPassword('c1', 'typed');
    expect(withSessionPassword(conn()).password).toBe('typed');
  });

  it('returns the connection unchanged when there is nothing to fill in', () => {
    const c = conn();
    expect(withSessionPassword(c)).toBe(c);
  });

  it('treats an EMPTY stored password as needing the session copy', () => {
    setSessionPassword('c1', 'typed');
    expect(withSessionPassword(conn({ password: '' })).password).toBe('typed');
  });
});

describe('a MONGODB-AWS URI that names an access key', () => {
  const keyUri = 'mongodb://AKIAKEY@h1:27017/?authMechanism=MONGODB-AWS';
  const aws = (uri: string, password?: string) =>
    ({ id: 'aws-1', uri, authMethod: 'none', password }) as unknown as ConnectionData;

  it('asks for the secret when there is none, and does not fall back to the machine identity', () => {
    expect(() => applyStoredPassword(aws(keyUri))).toThrow(PasswordRequiredError);
  });

  it('takes the credential out of the URI when the row or the session holds the secret', () => {
    const bare = 'mongodb://h1:27017/?authMechanism=MONGODB-AWS';
    expect(applyStoredPassword(aws(keyUri, 'secret'))).toBe(bare);
    setSessionPassword('aws-1', 'secret');
    expect(applyStoredPassword(aws(keyUri))).toBe(bare);
  });

  it('refuses a key typed with an empty secret', () => {
    const uri = 'mongodb://AKIAKEY:@h1:27017/?authMechanism=MONGODB-AWS';
    expect(() => buildMongoClientOptions(aws(uri))).toThrow(PasswordRequiredError);
  });

  it('leaves a URI with no access key to the credential chain of the driver', () => {
    const bare = 'mongodb://h1:27017/?authMechanism=MONGODB-AWS';
    expect(applyStoredPassword(aws(bare))).toBe(bare);
  });
});

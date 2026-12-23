import { afterEach, describe, expect, it } from 'bun:test';
import {
  __clearSessionPasswordsForTests,
  applySessionPassword,
  clearSessionPassword,
  hasSessionPassword,
  isAuthenticationFailure,
  PasswordRequiredError,
  setSessionPassword,
  uriNeedsPassword
} from '@sidecar/providers/profile/sessionPasswords';

/**
 * The "don't store this password" flow, at the layer that decides whether a password is needed.
 *
 * The detection is STRUCTURAL (a URI with a username and no credential), not a flag read off
 * the connection row. These cases mostly pin that: it covers a URI typed by hand exactly as it
 * covers one the form built, and it needs no migration for connections whose password was
 * removed by some other route.
 */
afterEach(() => {
  __clearSessionPasswordsForTests();
});

describe('uriNeedsPassword', () => {
  it('is true for a username with no credential', () => {
    expect(uriNeedsPassword('mongodb://alice@localhost:27017')).toBe(true);
    expect(uriNeedsPassword('mongodb+srv://alice@cluster0.abcd.mongodb.net')).toBe(true);
    expect(uriNeedsPassword('mongodb://alice@localhost:27017/shop?replicaSet=rs0')).toBe(true);
  });

  it('is false when the URI already carries a password', () => {
    expect(uriNeedsPassword('mongodb://alice:secret@localhost:27017')).toBe(false);
    // An empty password is still a password as far as the URI is concerned: the user chose it.
    expect(uriNeedsPassword('mongodb://alice:@localhost:27017')).toBe(false);
  });

  it('is false with no username at all', () => {
    // x.509, Kerberos and an unauthenticated server all look like this. There is nothing to ask
    // for, and prompting would be worse than useless.
    expect(uriNeedsPassword('mongodb://localhost:27017')).toBe(false);
    expect(
      uriNeedsPassword('mongodb+srv://cluster0.abcd.mongodb.net/?authMechanism=MONGODB-X509')
    ).toBe(false);
  });

  it('ignores an @ that is not in the authority', () => {
    // A database name or an option value may contain one; only the userinfo section counts.
    expect(uriNeedsPassword('mongodb://localhost:27017/db?appName=a@b')).toBe(false);
    // Without a port the authority has no ':' to accidentally make the check pass, so this is the
    // shape that needs the guard "the '@' must precede the first '/'". The line above alone leaves
    // that guard's removal green.
    expect(uriNeedsPassword('mongodb://localhost/db?appName=a@b')).toBe(false);
    expect(uriNeedsPassword('not-a-uri')).toBe(false);
  });

  it('is false for an @ with nothing before it', () => {
    // Malformed rather than realistic, but it reaches the same code as a real URI and "there is
    // no username" is the honest answer: prompting would ask for a password for nobody.
    expect(uriNeedsPassword('mongodb://@localhost')).toBe(false);
  });
});

describe('applySessionPassword', () => {
  it('returns a stored-password URI untouched', () => {
    const uri = 'mongodb://alice:secret@localhost:27017/shop';
    expect(applySessionPassword('c1', uri)).toBe(uri);
  });

  it('throws PasswordRequiredError when one is needed and none is held', () => {
    expect(() => applySessionPassword('c1', 'mongodb://alice@localhost:27017')).toThrow(
      PasswordRequiredError
    );
  });

  it('injects the held password, preserving the rest of the URI', () => {
    setSessionPassword('c1', 'p@ss word/1');
    expect(applySessionPassword('c1', 'mongodb://alice@localhost:27017/shop?replicaSet=rs0')).toBe(
      'mongodb://alice:p%40ss%20word%2F1@localhost:27017/shop?replicaSet=rs0'
    );
  });

  it('holds passwords PER connection', () => {
    setSessionPassword('c1', 'one');
    expect(hasSessionPassword('c2')).toBe(false);
    expect(() => applySessionPassword('c2', 'mongodb://alice@localhost')).toThrow(
      PasswordRequiredError
    );
    expect(applySessionPassword('c1', 'mongodb://alice@localhost')).toBe(
      'mongodb://alice:one@localhost'
    );
  });

  it('forgets a password on clear, so a typo can be corrected by reconnecting', () => {
    setSessionPassword('c1', 'typo');
    clearSessionPassword('c1');
    expect(hasSessionPassword('c1')).toBe(false);
    expect(() => applySessionPassword('c1', 'mongodb://alice@localhost')).toThrow(
      PasswordRequiredError
    );
  });

  it('accepts an empty string as an answer, distinct from no answer', () => {
    // A server can genuinely have a user with an empty password, and "the user pressed OK on an
    // empty box" must not loop the prompt forever.
    setSessionPassword('c1', '');
    expect(applySessionPassword('c1', 'mongodb://alice@localhost')).toBe(
      'mongodb://alice:@localhost'
    );
  });
});

describe('isAuthenticationFailure', () => {
  /**
   * The decision between "ask again" and "keep the answer". Each arm gets its own case, because
   * the real driver error satisfies TWO of them at once (`code: 18` AND a message reading
   * "Authentication failed."), so a single realistic fixture leaves either arm removable with
   * every test still green.
   */
  it('recognises the driver shape by code alone', () => {
    // Server selection can surface the code with a message about the socket instead.
    expect(
      isAuthenticationFailure({ code: 18, message: 'connection 4 to 127.0.0.1:27018 closed' })
    ).toBe(true);
    expect(isAuthenticationFailure({ codeName: 'AuthenticationFailed', message: 'nope' })).toBe(
      true
    );
  });

  it('recognises the driver shape by message alone', () => {
    // A wrapped or re-thrown error can lose the numeric code and keep the text.
    expect(isAuthenticationFailure(new Error('Authentication failed.'))).toBe(true);
    expect(
      isAuthenticationFailure(new Error('MongoServerSelectionError: authentication failed'))
    ).toBe(true);
  });

  it('covers the Atlas shape through the message arm, with no code special-case', () => {
    // Atlas raises its catch-all `8000` rather than an `AuthenticationFailed`, so the code arm
    // cannot see it. But "bad auth : authentication failed" is the message, and a dedicated
    // `code === 8000 && /bad auth/` arm could not be made to fail with that in place.
    expect(
      isAuthenticationFailure({ code: 8000, message: 'bad auth : authentication failed' })
    ).toBe(true);
    // Which matters, because `8000` alone means nothing.
    expect(isAuthenticationFailure({ code: 8000, message: 'atlas tier does not allow this' })).toBe(
      false
    );
  });

  it('is false for the failures that say nothing about the password', () => {
    // Keeping the held password through these is the point: a network blip must not re-prompt.
    expect(isAuthenticationFailure(new Error('connect ECONNREFUSED 127.0.0.1:27017'))).toBe(false);
    expect(isAuthenticationFailure({ code: 13, codeName: 'Unauthorized' })).toBe(false);
    expect(isAuthenticationFailure(new Error('Connection cancelled'))).toBe(false);
    expect(isAuthenticationFailure(undefined)).toBe(false);
    expect(isAuthenticationFailure('a string')).toBe(false);
  });
});

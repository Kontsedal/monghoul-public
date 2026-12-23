import { describe, expect, it } from 'bun:test';
import {
  injectUriOptionSecrets,
  injectUriPassword,
  ownsUriOptionSecret,
  sameEndpoint,
  stripUriOptionSecrets,
  stripUriPassword
} from '@sidecar/providers/mongodb/auth/uriCredentials';
import { MongoClient } from 'mongodb';

/**
 * `stripUriPassword` takes the password out of `connections.uri` on the way to disk, and
 * `injectUriPassword` puts it back on the way to the driver, so a round trip that loses a
 * character loses a working connection.
 *
 * The cases that matter are the ones a URL parser gets wrong. A MongoDB URI is not a WHATWG URL:
 * a seed list holds several comma-separated hosts, and a password may carry a percent-encoded `@`
 * or `:`. Everything here is hand-parsed for that reason, so every one of those shapes is pinned.
 */
describe('URI credentials', () => {
  describe('stripUriPassword', () => {
    it('takes the password out and leaves the username', () => {
      expect(stripUriPassword('mongodb://alice:hunter2@localhost:27017/shop')).toEqual({
        uri: 'mongodb://alice@localhost:27017/shop',
        password: 'hunter2'
      });
    });

    it('leaves a URI that has a username and no password alone', () => {
      // This is the shape `savePassword: false` has always stored, and the shape every stored URI
      // has since 1.12.0. Stripping it again must be a no-op or a migration would loop.
      expect(stripUriPassword('mongodb://alice@localhost:27017')).toEqual({
        uri: 'mongodb://alice@localhost:27017'
      });
    });

    it('leaves a URI with no credentials alone', () => {
      expect(stripUriPassword('mongodb://localhost:27017')).toEqual({
        uri: 'mongodb://localhost:27017'
      });
    });

    it('decodes a password that carries an @ and a colon', () => {
      // The separator is the LAST `@` in the authority. A first-`@` split would cut the password
      // in half and store the remainder in the host.
      const { uri, password } = stripUriPassword('mongodb://bob:p%40ss%3Aword@db.example.com/');
      expect(password).toBe('p@ss:word');
      expect(uri).toBe('mongodb://bob@db.example.com/');
    });

    it('handles an SRV URI', () => {
      expect(
        stripUriPassword('mongodb+srv://u:p@cluster0.ab12c.mongodb.net/?retryWrites=true')
      ).toEqual({
        uri: 'mongodb+srv://u@cluster0.ab12c.mongodb.net/?retryWrites=true',
        password: 'p'
      });
    });

    it('handles a seed list of several hosts', () => {
      const { uri, password } = stripUriPassword(
        'mongodb://u:p@a.example:27017,b.example:27017/db'
      );
      expect(password).toBe('p');
      expect(uri).toBe('mongodb://u@a.example:27017,b.example:27017/db');
    });

    it('ignores an @ that is in the database name or the options', () => {
      const uri = 'mongodb://localhost:27017/db?appName=me@host';
      expect(stripUriPassword(uri)).toEqual({ uri });
    });

    it('returns anything it cannot parse unchanged', () => {
      // A save must never fail because a URI has a shape this file did not expect.
      expect(stripUriPassword('not-a-uri')).toEqual({ uri: 'not-a-uri' });
      expect(stripUriPassword('')).toEqual({ uri: '' });
    });

    it('drops a trailing colon with no password after it', () => {
      expect(stripUriPassword('mongodb://alice:@localhost:27017')).toEqual({
        uri: 'mongodb://alice@localhost:27017'
      });
    });
  });

  describe('shapes a hand-rolled parser gets wrong', () => {
    // Every one of these is a real MongoDB URI shape, and each breaks a different naive split.
    it('handles an IPv6 literal, whose brackets contain colons', () => {
      const { uri, password } = stripUriPassword('mongodb://u:pw@[::1]:27017/db');
      expect(password).toBe('pw');
      expect(uri).toBe('mongodb://u@[::1]:27017/db');
      expect(injectUriPassword(uri, 'pw')).toBe('mongodb://u:pw@[::1]:27017/db');
    });

    it('handles a unix domain socket path, which contains a slash', () => {
      // `mongodb://%2Ftmp%2Fmongo.sock` is the encoded form the driver takes.
      const uri = 'mongodb://u:pw@%2Ftmp%2Fmongodb-27017.sock/db';
      expect(stripUriPassword(uri)).toEqual({
        uri: 'mongodb://u@%2Ftmp%2Fmongodb-27017.sock/db',
        password: 'pw'
      });
    });

    it('treats a password-only userinfo as having no username to attach to', () => {
      // `mongodb://:pw@host` has an empty username. There is nothing to inject back onto, so the
      // credential is taken out and `injectUriPassword` refuses to rebuild it.
      const { uri, password } = stripUriPassword('mongodb://:pw@host:27017');
      expect(password).toBe('pw');
      expect(uri).toBe('mongodb://@host:27017');
      expect(injectUriPassword(uri, 'pw')).toBe('mongodb://@host:27017');
    });

    it('uses the LAST @ in the authority, not the first', () => {
      // A bare `@` inside a password is not legal but users type it, and the driver tolerates it.
      const { uri, password } = stripUriPassword('mongodb://u:p@ss@host:27017');
      expect(password).toBe('p@ss');
      expect(uri).toBe('mongodb://u@host:27017');
    });

    it('ignores an @ that is only in the fragment', () => {
      const uri = 'mongodb://host:27017/db#note@home';
      expect(stripUriPassword(uri)).toEqual({ uri });
    });

    it('is not confused by a second :// inside the options', () => {
      const uri = 'mongodb://u:pw@host:27017/db?tlsCAFile=file://ca.pem';
      expect(stripUriPassword(uri)).toEqual({
        uri: 'mongodb://u@host:27017/db?tlsCAFile=file://ca.pem',
        password: 'pw'
      });
    });

    it('leaves a URI with an empty authority alone', () => {
      expect(stripUriPassword('mongodb://')).toEqual({ uri: 'mongodb://' });
      expect(stripUriPassword('mongodb://?a=1')).toEqual({ uri: 'mongodb://?a=1' });
    });

    it('handles a scheme it has never heard of, because it does not check', () => {
      // The validation lives in `validateConnection`. This file only splits.
      expect(stripUriPassword('postgres://u:pw@host/db')).toEqual({
        uri: 'postgres://u@host/db',
        password: 'pw'
      });
    });

    it('survives a password of several kilobytes', () => {
      const long = 'x'.repeat(4096);
      const built = injectUriPassword('mongodb://u@host', long);
      expect(stripUriPassword(built).password).toBe(long);
    });

    it('keeps a malformed percent escape as raw text rather than losing the password', () => {
      // `decodeURIComponent('%ZZ')` throws. Losing the password would be worse than keeping the
      // bytes: they round-trip through `injectUriPassword` either way, so the connection still
      // authenticates with exactly what the user typed.
      const { uri, password } = stripUriPassword('mongodb://u:%ZZbad@host:27017');
      expect(password).toBe('%ZZbad');
      expect(uri).toBe('mongodb://u@host:27017');
    });

    it('is idempotent: stripping twice changes nothing the second time', () => {
      const once = stripUriPassword('mongodb://u:pw@host:27017/db?a=1').uri;
      expect(stripUriPassword(once)).toEqual({ uri: once });
    });
  });

  describe('injectUriPassword', () => {
    it('puts the password back where it came from', () => {
      expect(injectUriPassword('mongodb://alice@localhost:27017/shop', 'hunter2')).toBe(
        'mongodb://alice:hunter2@localhost:27017/shop'
      );
    });

    it('percent-encodes a password with reserved characters', () => {
      expect(injectUriPassword('mongodb://bob@db.example.com/', 'p@ss:word')).toBe(
        'mongodb://bob:p%40ss%3Aword@db.example.com/'
      );
    });

    it('does nothing when there is no username to attach it to', () => {
      const uri = 'mongodb://localhost:27017';
      expect(injectUriPassword(uri, 'hunter2')).toBe(uri);
    });

    it('does not overwrite a credential the URI already has', () => {
      // Test Connection sends what the user typed. Preferring the stored copy over it would test
      // the wrong password and report the wrong answer.
      const uri = 'mongodb://alice:typed@localhost:27017';
      expect(injectUriPassword(uri, 'stored')).toBe(uri);
    });
  });

  describe('round trip', () => {
    for (const password of ['hunter2', 'p@ss:word', 'ü-ø-π', 'a/b\\c', '%%%', ' spaces ']) {
      it(`survives ${JSON.stringify(password)}`, () => {
        const original = injectUriPassword('mongodb://user@host:27017/db', password);
        expect(stripUriPassword(original)).toEqual({
          uri: 'mongodb://user@host:27017/db',
          password
        });
      });
    }
  });

  /**
   * The stored password is carried forward when a URI-mode save omits it, because that mode never
   * round-trips the credential. That rule has to stop where the URI stops describing the same
   * server, or pasting another cluster's credential-free string sends the old password to a host
   * it was never issued for.
   */
  describe('sameEndpoint', () => {
    it('ignores the password, the database and the options', () => {
      expect(
        sameEndpoint('mongodb://u:secret@h:27017/shop?a=1', 'mongodb://u@h:27017/other?b=2')
      ).toBe(true);
    });

    it('sees a changed host', () => {
      expect(sameEndpoint('mongodb://u@a.example:27017', 'mongodb://u@b.example:27017')).toBe(
        false
      );
    });

    it('sees a changed port and a changed user', () => {
      expect(sameEndpoint('mongodb://u@h:27017', 'mongodb://u@h:27018')).toBe(false);
      expect(sameEndpoint('mongodb://u@h:27017', 'mongodb://v@h:27017')).toBe(false);
    });

    it('sees a changed scheme, because SRV resolves somewhere else entirely', () => {
      expect(sameEndpoint('mongodb://u@h', 'mongodb+srv://u@h')).toBe(false);
    });

    it('treats a credential-less URI as a different user than a named one', () => {
      expect(sameEndpoint('mongodb://u@h:27017', 'mongodb://h:27017')).toBe(false);
    });

    it('compares a seed list as a whole', () => {
      expect(
        sameEndpoint('mongodb://u@a:27017,b:27017/db', 'mongodb://u@a:27017,b:27017/other')
      ).toBe(true);
      expect(sameEndpoint('mongodb://u@a:27017,b:27017', 'mongodb://u@a:27017,c:27017')).toBe(
        false
      );
    });

    it('falls back to equality for anything it cannot parse', () => {
      expect(sameEndpoint('nonsense', 'nonsense')).toBe(true);
      expect(sameEndpoint('nonsense', 'other')).toBe(false);
    });
  });
  /**
   * The OTHER place a URI holds a password.
   *
   * `stripUriPassword` reads the userinfo section and nothing else, so `?proxyPassword=hunter2`
   * would stay in the plain `connections.uri` column exactly as typed. The driver reads options
   * through a case-folding `URLSearchParams`, so these cases pin the two things that follow: the
   * option name matches in any case, and the value decodes with a `+` as a space.
   */
  describe('stripUriOptionSecrets', () => {
    it('takes a proxy password out and keeps every other option', () => {
      expect(
        stripUriOptionSecrets(
          'mongodb://host/shop?proxyHost=p&proxyUsername=u&proxyPassword=hunter2&retryWrites=true'
        )
      ).toEqual({
        uri: 'mongodb://host/shop?proxyHost=p&proxyUsername=u&retryWrites=true',
        secrets: { proxyPassword: 'hunter2' }
      });
    });

    it('takes both option secrets out at once', () => {
      const result = stripUriOptionSecrets(
        'mongodb://host/?tlsCertificateKeyFile=/c.pem&tlsCertificateKeyFilePassword=pem1&proxyHost=p&proxyPassword=pw2'
      );
      expect(result.uri).toBe('mongodb://host/?tlsCertificateKeyFile=/c.pem&proxyHost=p');
      expect(result.secrets).toEqual({
        tlsCertificateKeyFilePassword: 'pem1',
        proxyPassword: 'pw2'
      });
    });

    it('matches the option name in any case, because the driver does', () => {
      expect(stripUriOptionSecrets('mongodb://host/?proxyHost=p&PROXYPASSWORD=hunter2')).toEqual({
        uri: 'mongodb://host/?proxyHost=p',
        secrets: { proxyPassword: 'hunter2' }
      });
    });

    it('reads a + as a space, the way the driver reads it', () => {
      // `URLSearchParams` decodes `+` to a space before it percent-decodes, and the driver parses
      // its options with one. A bare `decodeURIComponent` would store `a+b` and hand the driver a
      // different password than it had.
      expect(
        stripUriOptionSecrets('mongodb://host/?proxyHost=p&proxyPassword=a+b').secrets
      ).toEqual({ proxyPassword: 'a b' });
      expect(
        stripUriOptionSecrets('mongodb://host/?proxyHost=p&proxyPassword=a%2Bb').secrets
      ).toEqual({ proxyPassword: 'a+b' });
    });

    it('keeps the raw text of a password with a malformed escape', () => {
      // `stripUriPassword` makes the same choice for the same reason: losing the password is
      // worse than writing it back re-encoded.
      expect(
        stripUriOptionSecrets('mongodb://host/?proxyHost=p&proxyPassword=100%sure').secrets
      ).toEqual({ proxyPassword: '100%sure' });
    });

    it('drops the ? when the secret was the only option', () => {
      expect(stripUriOptionSecrets('mongodb://host/shop?proxyPassword=hunter2')).toEqual({
        uri: 'mongodb://host/shop',
        secrets: { proxyPassword: 'hunter2' }
      });
    });

    it('leaves a URI with no option secrets alone', () => {
      const clean = 'mongodb://alice@host:27017/shop?retryWrites=true&w=majority';
      expect(stripUriOptionSecrets(clean)).toEqual({ uri: clean, secrets: {} });
      expect(stripUriOptionSecrets('mongodb://host')).toEqual({
        uri: 'mongodb://host',
        secrets: {}
      });
    });

    it('ignores an option that names a secret with no value', () => {
      // `proxyPassword=` is not a password. Storing an empty string would give rule 3b nothing to
      // preserve and would rewrite the column for no reason.
      const uri = 'mongodb://host/?proxyHost=p&proxyPassword=';
      expect(stripUriOptionSecrets(uri)).toEqual({ uri, secrets: {} });
    });

    it('is a no-op on a URI it has already sanitised', () => {
      const once = stripUriOptionSecrets('mongodb://host/?proxyHost=p&proxyPassword=hunter2').uri;
      expect(stripUriOptionSecrets(once)).toEqual({ uri: once, secrets: {} });
    });
  });

  describe('ownsUriOptionSecret', () => {
    it('is true only while the URI still names the owning option', () => {
      const withProxy = 'mongodb://host/?proxyHost=p&proxyUsername=u';
      expect(ownsUriOptionSecret(withProxy, 'proxyPassword')).toBe(true);
      expect(ownsUriOptionSecret(withProxy, 'tlsCertificateKeyFilePassword')).toBe(false);
      expect(ownsUriOptionSecret('mongodb://host/?proxyUsername=u', 'proxyPassword')).toBe(false);
      expect(ownsUriOptionSecret('mongodb://host', 'proxyPassword')).toBe(false);
    });
  });

  describe('injectUriOptionSecrets', () => {
    it('writes the option back, percent-encoded', () => {
      expect(
        injectUriOptionSecrets('mongodb://host/?proxyHost=p&proxyUsername=u', {
          proxyPassword: 'a b&c'
        })
      ).toBe('mongodb://host/?proxyHost=p&proxyUsername=u&proxyPassword=a%20b%26c');
    });

    it('writes nothing when the owning option has left the URI', () => {
      // The driver refuses `proxyPassword` without `proxyHost`, so putting it back would turn a
      // working connection into a parse error.
      const uri = 'mongodb://host/?retryWrites=true';
      expect(injectUriOptionSecrets(uri, { proxyPassword: 'hunter2' })).toBe(uri);
    });

    it('leaves an option the URI already carries alone', () => {
      // What the user typed this minute beats the stored copy, which is the direction
      // `injectUriPassword` takes for the same reason.
      const uri = 'mongodb://host/?proxyHost=p&proxyPassword=typed';
      expect(injectUriOptionSecrets(uri, { proxyPassword: 'stored' })).toBe(uri);
    });

    it('does nothing when there is no secret to write', () => {
      const uri = 'mongodb://host/?proxyHost=p';
      expect(injectUriOptionSecrets(uri, {})).toBe(uri);
      expect(injectUriOptionSecrets(uri, { proxyPassword: '' })).toBe(uri);
    });

    it('round-trips both secrets back to the value the driver would read', () => {
      const typed =
        'mongodb://host/?proxyHost=p&proxyPassword=a+b&tlsCertificateKeyFile=/c.pem&tlsCertificateKeyFilePassword=p%3Aw';
      const { uri, secrets } = stripUriOptionSecrets(typed);
      expect(uri).not.toContain('proxyPassword');
      expect(uri).not.toContain('tlsCertificateKeyFilePassword');

      const back = injectUriOptionSecrets(uri, secrets);
      // Not byte for byte: the value is re-encoded, so `a+b` comes back as `a%20b`. Both read as
      // "a b" through a `URLSearchParams`, which is what the driver parses them with.
      const read = new URLSearchParams(back.slice(back.indexOf('?') + 1));
      expect(read.get('proxyPassword')).toBe('a b');
      expect(read.get('tlsCertificateKeyFilePassword')).toBe('p:w');
    });
  });

  /**
   * The THIRD place a URI holds a credential: one entry inside `authMechanismProperties`.
   *
   * `AWS_SESSION_TOKEN` is not an option of its own, so it needs the comma-and-colon record
   * parsed and rebuilt. The record folds a key's case and its parser takes the last of a repeated
   * key, and the driver decodes the whole option value before it splits it. Every case below pins
   * one of those three, because a rebuild that disagrees with any of them hands the driver a
   * different token than it had.
   */
  describe('stripUriOptionSecrets, for a record entry', () => {
    it('takes the token out and drops the option it was alone in', () => {
      // `authMechanismProperties=` with no value is a parse error, so the option cannot be left
      // empty: "URI option authMechanismProperties cannot be specified with no value".
      expect(
        stripUriOptionSecrets(
          'mongodb://host/shop?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:tok'
        )
      ).toEqual({
        uri: 'mongodb://host/shop?authMechanism=MONGODB-AWS',
        secrets: { uriAwsSessionToken: 'tok' }
      });
    });

    it('keeps the entries beside it and rebuilds the record', () => {
      expect(
        stripUriOptionSecrets(
          'mongodb://host/?authMechanism=MONGODB-AWS&authMechanismProperties=SERVICE_NAME:mongodb,AWS_SESSION_TOKEN:tok,SERVICE_REALM:r'
        )
      ).toEqual({
        uri: 'mongodb://host/?authMechanism=MONGODB-AWS&authMechanismProperties=SERVICE_NAME:mongodb,SERVICE_REALM:r',
        secrets: { uriAwsSessionToken: 'tok' }
      });
    });

    it('matches the entry key in any case, because the record folds it', () => {
      expect(
        stripUriOptionSecrets('mongodb://host/?authMechanismProperties=aws_session_token:tok')
          .secrets
      ).toEqual({ uriAwsSessionToken: 'tok' });
    });

    it('matches the option name in any case, because the driver does', () => {
      expect(
        stripUriOptionSecrets('mongodb://host/?AUTHMECHANISMPROPERTIES=AWS_SESSION_TOKEN:tok')
          .secrets
      ).toEqual({ uriAwsSessionToken: 'tok' });
    });

    it('decodes the option value before it splits it, the way the driver does', () => {
      // A `+` is a space and `%3A` is a colon, and only the FIRST colon of an entry separates the
      // key from the value. So `a%3Ab` is one value of `a:b` rather than two entries.
      expect(
        stripUriOptionSecrets('mongodb://host/?authMechanismProperties=AWS_SESSION_TOKEN:a+b')
          .secrets
      ).toEqual({ uriAwsSessionToken: 'a b' });
      expect(
        stripUriOptionSecrets('mongodb://host/?authMechanismProperties=AWS_SESSION_TOKEN:a%3Ab')
          .secrets
      ).toEqual({ uriAwsSessionToken: 'a:b' });
    });

    it('takes the last of a repeated key, which is what the record answers', () => {
      expect(
        stripUriOptionSecrets(
          'mongodb://host/?authMechanismProperties=AWS_SESSION_TOKEN:one,AWS_SESSION_TOKEN:two'
        ).secrets
      ).toEqual({ uriAwsSessionToken: 'two' });
    });

    it('ignores an entry with no value', () => {
      // `AWS_SESSION_TOKEN:` is not a token, by the same rule as `proxyPassword=` above.
      const uri = 'mongodb://host/?authMechanismProperties=AWS_SESSION_TOKEN:';
      expect(stripUriOptionSecrets(uri)).toEqual({ uri, secrets: {} });
    });

    it('leaves a record with no token in it exactly as typed', () => {
      // Byte for byte, rather than re-encoded. A record with no secret is not this function's
      // business, and rewriting it would put a diff in the column for nothing.
      const uri = 'mongodb://host/?authMechanismProperties=SERVICE_NAME:mongo%64b';
      expect(stripUriOptionSecrets(uri)).toEqual({ uri, secrets: {} });
    });

    it('is a no-op on a URI it has already sanitised', () => {
      const once = stripUriOptionSecrets(
        'mongodb://host/?authMechanism=MONGODB-AWS&authMechanismProperties=SERVICE_NAME:m,AWS_SESSION_TOKEN:tok'
      ).uri;
      expect(stripUriOptionSecrets(once)).toEqual({ uri: once, secrets: {} });
    });

    it('takes all three secrets out of one URI', () => {
      const result = stripUriOptionSecrets(
        'mongodb://host/?proxyHost=p&proxyPassword=pw&tlsCertificateKeyFile=/c.pem&tlsCertificateKeyFilePassword=pem&authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:tok'
      );
      expect(result.uri).toBe(
        'mongodb://host/?proxyHost=p&tlsCertificateKeyFile=/c.pem&authMechanism=MONGODB-AWS'
      );
      expect(result.secrets).toEqual({
        proxyPassword: 'pw',
        tlsCertificateKeyFilePassword: 'pem',
        uriAwsSessionToken: 'tok'
      });
    });
  });

  describe('ownsUriOptionSecret, for a record entry', () => {
    it('reads authMechanism rather than the option the entry lives in', () => {
      // The strip DROPS `authMechanismProperties` when the token was its only entry, so the option
      // the entry came from is gone the moment the secret is stored. With that option as the
      // owner, rule 1d would clear the value the same save had just written.
      expect(
        ownsUriOptionSecret('mongodb://host/?authMechanism=MONGODB-AWS', 'uriAwsSessionToken')
      ).toBe(true);
      expect(ownsUriOptionSecret('mongodb://host/?retryWrites=true', 'uriAwsSessionToken')).toBe(
        false
      );
      expect(ownsUriOptionSecret('mongodb://host', 'uriAwsSessionToken')).toBe(false);
    });
  });

  /**
   * A record secret is never written back into a URI, which is a rule rather than a case.
   *
   * A round trip that merges the token into the record, recreates the option the strip dropped or
   * re-encodes the value produces a URI the driver REFUSES (`AWS_SESSION_TOKEN cannot be provided
   * when using MONGODB-AWS`), and under any other mechanism the entry does nothing at all. So the
   * reinjection declines, and `AWS_CREDENTIAL_PROVIDER` carries the token instead
   * (`awsOptionsForUriMode`).
   */
  describe('injectUriOptionSecrets, for a record entry', () => {
    it('does not write the token back, under the mechanism that reads it', () => {
      const uri = 'mongodb://host/shop?authMechanism=MONGODB-AWS';
      expect(injectUriOptionSecrets(uri, { uriAwsSessionToken: 'tok' })).toBe(uri);
    });

    it('does not write it back under any other mechanism either', () => {
      // Inert there rather than refused, and a credential does not go back into a string for
      // nothing.
      const uri = 'mongodb://host/?authMechanism=GSSAPI&authMechanismProperties=SERVICE_NAME:m';
      expect(injectUriOptionSecrets(uri, { uriAwsSessionToken: 'tok' })).toBe(uri);
    });

    it('still writes the two plain option secrets from the same call', () => {
      // The record secret declining must not stop its neighbours.
      const back = injectUriOptionSecrets('mongodb://host/?proxyHost=p&authMechanism=MONGODB-AWS', {
        proxyPassword: 'pw',
        uriAwsSessionToken: 'tok'
      });
      expect(back).toContain('proxyPassword=pw');
      expect(back).not.toContain('AWS_SESSION_TOKEN');
    });
  });

  /**
   * The round trip, read back through the REAL driver rather than through a second parser.
   *
   * `new MongoClient()` parses the URI and builds its options without any network call, so the
   * value the driver would actually authenticate with is readable here. Every rule the two
   * rebuilds above follow comes from this parser, and a test that re-implements it can agree with
   * the code and still be wrong about the driver.
   */
  describe('the round trip through the driver', () => {
    const read = (uri: string): Record<string, string> | undefined =>
      new MongoClient(uri).options.credentials?.mechanismProperties;

    it('gives the driver the same token it had', () => {
      const typed =
        'mongodb://host/?authMechanismProperties=SERVICE_NAME:mongodb,AWS_SESSION_TOKEN:a+b';
      expect(read(typed)).toEqual({ SERVICE_NAME: 'mongodb', AWS_SESSION_TOKEN: 'a b' });

      const { uri, secrets } = stripUriOptionSecrets(typed);
      expect(uri).not.toContain('AWS_SESSION_TOKEN');
      // No `authMechanism`, so nothing owns the token and it is not written back. The stored URI
      // still has to parse, which is what this half checks.
      expect(read(uri)).toEqual({ SERVICE_NAME: 'mongodb' });
      expect(secrets).toEqual({ uriAwsSessionToken: 'a b' });
    });

    it('leaves a parseable URI behind once the token is out of it', () => {
      const typed =
        'mongodb://host/?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:a:b%20c';
      // The URI as typed does not parse at all: this mechanism refuses that entry.
      expect(() => read(typed)).toThrow(/AWS_SESSION_TOKEN cannot be provided/);

      const { uri, secrets } = stripUriOptionSecrets(typed);
      // Only the FIRST colon of an entry separates the key from the value, so the value is the
      // whole `a:b c` rather than `a`.
      expect(secrets).toEqual({ uriAwsSessionToken: 'a:b c' });
      expect(uri).toBe('mongodb://host/?authMechanism=MONGODB-AWS');
      // And the stored URI parses, which the typed one did not. That is the whole point of taking
      // the entry out: the credential leaves the plain column AND the string starts working.
      expect(() => read(uri)).not.toThrow();
      expect(read(uri)).toEqual({});
    });

    it('refuses the token under the mechanism that reads it, which is why nothing here fixes that', () => {
      // `mongodb@7.6.0` throws for the ONE mechanism the token belongs to, so a round trip cannot
      // produce a working AWS connection and does not try to. It takes the credential out of the
      // plain column and puts back what the user typed.
      expect(() =>
        read(
          'mongodb://host/?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:tok'
        )
      ).toThrow(/AWS_SESSION_TOKEN cannot be provided/);
    });
  });
});

import { describe, expect, it } from 'bun:test';
import { sameEndpoint } from '@shared/providers/mongodb/mongoUriEndpoint';

/**
 * The one question this answers: has the user repointed this connection?
 *
 * Both sides of the app ask it, and a wrong answer costs a credential in either direction. A false
 * "different" deletes a working password on a cosmetic edit. A false "the same" sends that
 * password to a server it was never issued for, at connect and at Test alike.
 *
 * Each normalisation case below would be a false "different", and the repointing check runs ahead
 * of the read-only carry-forward, so it would delete a password that a launch with no key could
 * not even read.
 */

describe('sameEndpoint', () => {
  describe('the same endpoint, spelled differently', () => {
    const same: Array<[string, string, string]> = [
      ['the default port written out', 'mongodb://u@host', `mongodb://u@host:27017`],
      [
        'the host in another case',
        'mongodb://u@Cluster0.Example.NET',
        'mongodb://u@cluster0.example.net'
      ],
      ['the scheme in another case', 'MONGODB://u@host:27017', 'mongodb://u@host:27017'],
      [
        'a seed list in another order',
        'mongodb://u@a.example:27017,b.example:27017',
        'mongodb://u@b.example:27017,a.example:27017'
      ],
      [
        'a seed list with the default port on one side only',
        'mongodb://u@a.example,b.example:27017',
        'mongodb://u@a.example:27017,b.example'
      ],
      ['the database added', 'mongodb://u@host:27017', 'mongodb://u@host:27017/shop'],
      [
        'the options changed',
        'mongodb://u@host:27017/shop',
        'mongodb://u@host:27017/shop?retryWrites=true'
      ],
      [
        'the password removed, which is the whole point',
        'mongodb://u:hunter2@host:27017',
        'mongodb://u@host:27017'
      ],
      [
        'an SRV host in another case',
        'mongodb+srv://u@Cluster0.ab12c.MongoDB.net',
        'mongodb+srv://u@cluster0.ab12c.mongodb.net'
      ],
      ['an IPv6 literal with the default port', 'mongodb://u@[::1]', 'mongodb://u@[::1]:27017'],
      ['no userinfo at all', 'mongodb://host', 'mongodb://host:27017/db']
    ];

    for (const [name, a, b] of same) {
      it(`answers the same for ${name}`, () => {
        expect(sameEndpoint(a, b)).toBe(true);
        // Symmetric, or the answer would depend on which side the repository happened to pass.
        expect(sameEndpoint(b, a)).toBe(true);
      });
    }
  });

  describe('a genuine repoint', () => {
    const different: Array<[string, string, string]> = [
      ['another host', 'mongodb://u@cluster0.example.net', 'mongodb://u@cluster9.example.net'],
      ['another port', 'mongodb://u@host:27017', 'mongodb://u@host:27018'],
      ['another user', 'mongodb://alice@host:27017', 'mongodb://bob@host:27017'],
      [
        'a username that differs only in case, because a user name is case-sensitive',
        'mongodb://Alice@host:27017',
        'mongodb://alice@host:27017'
      ],
      [
        'SRV against direct, which are different lookups',
        'mongodb+srv://u@cluster0.example.net',
        'mongodb://u@cluster0.example.net'
      ],
      [
        'a host added to the seed list',
        'mongodb://u@a.example:27017',
        'mongodb://u@a.example:27017,b.example:27017'
      ],
      ['a username added', 'mongodb://host:27017', 'mongodb://u@host:27017'],
      ['a username removed', 'mongodb://u@host:27017', 'mongodb://host:27017']
    ];

    for (const [name, a, b] of different) {
      it(`answers different for ${name}`, () => {
        expect(sameEndpoint(a, b)).toBe(false);
        expect(sameEndpoint(b, a)).toBe(false);
      });
    }
  });

  describe('what it cannot parse', () => {
    // An exact comparison, rather than a guess. Answering "the same" for two strings it does not
    // understand would carry a credential on no evidence at all.
    it('answers the same only for two identical unparsable strings', () => {
      expect(sameEndpoint('nonsense', 'nonsense')).toBe(true);
      expect(sameEndpoint('nonsense', 'other nonsense')).toBe(false);
      expect(sameEndpoint('', '')).toBe(true);
    });

    it('answers different when only one side parses', () => {
      expect(sameEndpoint('mongodb://u@host:27017', 'host:27017')).toBe(false);
    });
  });

  it('is not fooled by an @ or a comma after the authority', () => {
    // The authority ends at the first `/`, `?` or `#`, so neither of these is a host.
    expect(
      sameEndpoint(
        'mongodb://u@host:27017/db?appName=me@home,elsewhere',
        'mongodb://u@host:27017/other'
      )
    ).toBe(true);
  });
});

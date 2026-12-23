import { describe, expect, it } from 'bun:test';
import {
  AWS_SESSION_TOKEN_KEY,
  decodeOptionValue,
  isEntry,
  isOption,
  optionSection,
  readRecord,
  splitOptions,
  splitRecord,
  withOptions,
  writeRecord
} from '@shared/providers/mongodb/mongoUriOptions';

/**
 * The record layer has one implementation, shared by the sidecar and the renderer.
 *
 * The sidecar reads `authMechanismProperties` in `uriCredentials.ts`, to take `AWS_SESSION_TOKEN`
 * out of a stored URI. The renderer reads it in `connectionModal.helpers.ts`, to lift the same
 * entry into the AWS IAM form when a URI is pasted. Both split on `,` and then on the first `:`,
 * fold the key's case, and decode the way `URLSearchParams` does.
 *
 * So the load-bearing case here is the last describe block: the two entry points have to return
 * the same entries for the same URI. The sidecar reads a raw query segment through `readRecord`,
 * which applies the driver's decode itself. The renderer holds a `URLSearchParams` value, which
 * the class has decoded already, so it calls `splitRecord`. If those two ever disagree, a
 * temporary AWS credential does not authenticate and nothing says why.
 */

describe('optionSection', () => {
  it('is null when the URI names no options', () => {
    expect(optionSection('mongodb://host:27017/db')).toBeNull();
  });

  it('starts at the first ? and runs to the end', () => {
    const uri = 'mongodb://host/?a=1&b=2';
    const section = optionSection(uri);
    expect(section).not.toBeNull();
    expect(uri.slice((section?.start ?? 0) + 1, section?.end)).toBe('a=1&b=2');
  });

  it('ends at the first # after the ?', () => {
    const uri = 'mongodb://host/?a=1#frag';
    const section = optionSection(uri);
    expect(uri.slice((section?.start ?? 0) + 1, section?.end)).toBe('a=1');
  });
});

describe('splitOptions', () => {
  it('keeps the name and the value exactly as typed', () => {
    expect(splitOptions('proxyPassword=a%2Bb&tls=true')).toEqual([
      { name: 'proxyPassword', value: 'a%2Bb', text: 'proxyPassword=a%2Bb' },
      { name: 'tls', value: 'true', text: 'tls=true' }
    ]);
  });

  it('reads an option with no = as a name and an empty value', () => {
    expect(splitOptions('retryWrites')).toEqual([
      { name: 'retryWrites', value: '', text: 'retryWrites' }
    ]);
  });

  it('drops an empty segment rather than reporting a nameless option', () => {
    expect(splitOptions('a=1&&b=2')).toHaveLength(2);
  });

  it('splits at the FIRST =, so a value may hold one', () => {
    expect(splitOptions('proxyPassword=a=b')[0]?.value).toBe('a=b');
  });
});

describe('isOption', () => {
  it('matches the name without case, the way the driver does', () => {
    const option = { name: 'AUTHMECHANISMPROPERTIES', value: '', text: '' };
    expect(isOption(option, 'authMechanismProperties')).toBe(true);
  });

  it('does not match a different option', () => {
    expect(isOption({ name: 'tls', value: '', text: '' }, 'tlsCertificateKeyFile')).toBe(false);
  });
});

describe('withOptions', () => {
  const uri = 'mongodb://host/db?a=1&b=2';
  const section = optionSection(uri) ?? { start: 0, end: 0 };

  it('writes the kept options back in place', () => {
    expect(withOptions(uri, section, ['b=2'])).toBe('mongodb://host/db?b=2');
  });

  it('drops the ? when nothing is left', () => {
    expect(withOptions(uri, section, [])).toBe('mongodb://host/db');
  });

  it('keeps a fragment after the option section', () => {
    const withFragment = 'mongodb://host/db?a=1#f';
    const fragmentSection = optionSection(withFragment) ?? { start: 0, end: 0 };
    expect(withOptions(withFragment, fragmentSection, ['a=2'])).toBe('mongodb://host/db?a=2#f');
  });
});

describe('decodeOptionValue', () => {
  it('turns a + into a space before it percent-decodes', () => {
    expect(decodeOptionValue('a+b')).toBe('a b');
    expect(decodeOptionValue('a%2Bb')).toBe('a+b');
  });

  it('keeps the raw text when an escape is malformed', () => {
    // A bare `%` in a password nobody encoded. Losing the password is worse than keeping the text.
    expect(decodeOptionValue('100%')).toBe('100%');
    expect(decodeOptionValue('%ZZ')).toBe('%ZZ');
  });

  it('reads what URLSearchParams reads', () => {
    for (const raw of ['a+b', 'a%2Bb', 'a%20b', 'AWS_SESSION_TOKEN%3Atok', 'x%3Ay%2Cz%3A1']) {
      expect(decodeOptionValue(raw)).toBe(new URLSearchParams(`v=${raw}`).get('v') ?? '');
    }
  });
});

describe('splitRecord', () => {
  it('splits on the comma and then on the FIRST colon', () => {
    expect(splitRecord('SERVICE_NAME:mongodb,AWS_SESSION_TOKEN:a:b')).toEqual([
      { key: 'SERVICE_NAME', value: 'mongodb' },
      { key: 'AWS_SESSION_TOKEN', value: 'a:b' }
    ]);
  });

  it('reads an entry with no colon as a key and an empty value', () => {
    expect(splitRecord('CANONICALIZE_HOST_NAME')).toEqual([
      { key: 'CANONICALIZE_HOST_NAME', value: '' }
    ]);
  });

  it('is empty for an empty value', () => {
    expect(splitRecord('')).toEqual([]);
  });

  it('drops an empty entry rather than reporting a nameless one', () => {
    expect(splitRecord('A:1,,B:2')).toHaveLength(2);
  });
});

describe('readRecord', () => {
  it('decodes the whole value and THEN splits it', () => {
    // Measured on mongodb@7.6.0: the driver sees ONE entry whose value holds a colon.
    expect(readRecord('AWS_SESSION_TOKEN:a%3Ab')).toEqual([
      { key: 'AWS_SESSION_TOKEN', value: 'a:b' }
    ]);
  });

  it('sees a %2C as the start of the next entry, the way the driver does', () => {
    // The case a raw-text splitter gets wrong: the driver reads two entries and a live token.
    expect(readRecord('X:1%2CAWS_SESSION_TOKEN:tok')).toEqual([
      { key: 'X', value: '1' },
      { key: 'AWS_SESSION_TOKEN', value: 'tok' }
    ]);
  });
});

describe('writeRecord', () => {
  it('encodes each key and value and leaves the : and the , raw', () => {
    expect(writeRecord([{ key: 'SERVICE_NAME', value: 'my svc' }])).toBe('SERVICE_NAME:my%20svc');
  });

  it('is the inverse of readRecord for the entries the driver can carry', () => {
    const entries = [
      { key: 'SERVICE_NAME', value: 'mongodb' },
      { key: 'X', value: 'a:b' },
      { key: 'Y', value: '100%' }
    ];
    expect(readRecord(writeRecord(entries))).toEqual(entries);
  });
});

describe('isEntry', () => {
  it('matches the key without case, because the record folds it', () => {
    expect(isEntry({ key: 'aws_session_token', value: 'tok' }, AWS_SESSION_TOKEN_KEY)).toBe(true);
    expect(isEntry({ key: 'AWS_Session_Token', value: 'tok' }, AWS_SESSION_TOKEN_KEY)).toBe(true);
  });

  it('does not match another entry of the same record', () => {
    expect(isEntry({ key: 'SERVICE_NAME', value: 'mongodb' }, AWS_SESSION_TOKEN_KEY)).toBe(false);
  });
});

/**
 * The equivalence the shared module exists for.
 *
 * `readRecord` is what the sidecar calls on a raw query segment. `splitRecord` over a
 * `URLSearchParams` value is what the renderer calls, because the class has already applied the
 * decode. The two have to return the same entries.
 */
describe('the sidecar entry point and the renderer entry point agree', () => {
  const queries = [
    'authMechanismProperties=AWS_SESSION_TOKEN:tok',
    'authMechanismProperties=SERVICE_NAME:mongodb,AWS_SESSION_TOKEN:tok',
    'authMechanismProperties=aws_session_token:tok',
    'authMechanismProperties=AWS_SESSION_TOKEN:a%3Ab',
    'authMechanismProperties=X:1%2CAWS_SESSION_TOKEN:tok',
    'authMechanismProperties=SERVICE_NAME:my+svc,AWS_SESSION_TOKEN:tok',
    'authMechanismProperties=CANONICALIZE_HOST_NAME',
    'authMechanismProperties='
  ];

  for (const query of queries) {
    it(`agrees on ?${query}`, () => {
      const raw = splitOptions(query)[0]?.value ?? '';
      const decoded = new URLSearchParams(query).get('authMechanismProperties') ?? '';
      expect(readRecord(raw)).toEqual(splitRecord(decoded));
    });
  }

  it('agrees on the token both sides lift out', () => {
    const query = 'authMechanismProperties=SERVICE_NAME:mongodb,aws_session_token:tok';
    const raw = splitOptions(query)[0]?.value ?? '';
    const decoded = new URLSearchParams(query).get('authMechanismProperties') ?? '';
    const fromSidecar = readRecord(raw).find((entry) => isEntry(entry, AWS_SESSION_TOKEN_KEY));
    const fromRenderer = splitRecord(decoded).find((entry) =>
      isEntry(entry, AWS_SESSION_TOKEN_KEY)
    );
    expect(fromSidecar?.value).toBe('tok');
    expect(fromRenderer?.value).toBe('tok');
  });
});

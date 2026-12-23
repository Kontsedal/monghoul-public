import { parseRedisUrl, redisUrlSummary } from '@shared/providers/redis/redisUrl';
import { describe, expect, it } from 'vitest';

/**
 * The Redis Paste URL parser: the fields a `redis://` or `rediss://` URL gives, the refusals by
 * name, the query options as notes, and no URL, user or password in an error or the summary.
 */

const ok = (text: string) => {
  const result = parseRedisUrl(text);
  if (!result.ok) throw new Error(result.error);
  return result;
};
const error = (text: string) => {
  const result = parseRedisUrl(text);
  if (result.ok) throw new Error('parsed');
  return result.error;
};

describe('parseRedisUrl', () => {
  it('reads the host, port, user, password and database; redis:// is TLS off', () => {
    expect(ok('redis://app:s3cr%40t@cache.internal:6380/3').fields).toEqual({
      host: 'cache.internal',
      port: 6380,
      username: 'app',
      password: 's3cr@t',
      database: 3,
      tlsMode: 'disable'
    });
  });

  it('rediss:// is TLS with the system CAs, in any case', () => {
    expect(ok('REDISS://cache.internal').fields).toEqual({
      host: 'cache.internal',
      tlsMode: 'verify-system'
    });
  });

  it(':password@ is the default user; user@ names the user only; none names neither', () => {
    expect(ok('redis://:only@h').fields).toMatchObject({ username: '', password: 'only' });
    const userOnly = ok('redis://ann@h').fields;
    expect(userOnly.username).toBe('ann');
    expect(userOnly.password).toBeUndefined();
    const none = ok('redis://h').fields;
    expect(none.username).toBeUndefined();
    expect(none.password).toBeUndefined();
  });

  it('reads an IPv6 host, and leaves the database for / or no path', () => {
    expect(ok('redis://[::1]:6379/').fields).toEqual({
      host: '::1',
      port: 6379,
      tlsMode: 'disable'
    });
  });

  it('turns a query option into a note, not an error', () => {
    expect(ok('redis://h/0?timeout=5&protocol=3').notes).toEqual([
      "The URL's option timeout was not used. Set Connect timeout on the Advanced tab.",
      "The URL's option protocol was not used. Set it in the form."
    ]);
  });

  it('refuses another scheme, Sentinel and a socket by name', () => {
    expect(error('http://h')).toBe('The URL must start with redis:// or rediss://.');
    expect(error('redis+sentinel://h:26379')).toContain('Sentinel is not supported');
    expect(error('unix:///tmp/redis.sock')).toContain('Unix socket');
  });

  it('refuses a bad database, port, host and encoding, with no secret in the text', () => {
    const secret = 'zq@x/zz9';
    const texts = [
      error('redis://h/3/4'),
      error('redis://h/x'),
      error('redis://h/65536'),
      error('redis://h:0'),
      error('redis://h:65536'),
      error('redis://:@'),
      error(`redis://u:${secret}@h`),
      error('redis://u:%00@h'),
      error('redis://h#frag')
    ];
    expect(texts).toEqual([
      'The path of the URL must be a database number.',
      'The path of the URL must be a database number.',
      'The database must be 0 to 65535.',
      'The port must be 1 to 65535.',
      'The port must be 1 to 65535.',
      'The URL must name a host.',
      'Percent-encode @, :, /, ? and # in the user name and the password.',
      'The password in the URL must not hold a NUL character.',
      'The URL must not have a # part.'
    ]);
    for (const text of texts) expect(text).not.toContain('zz9');
  });
});

describe('edge cases of the URL parse', () => {
  it('refuses an IPv6 host with no brackets, two ports, and a / or blank in the host', () => {
    expect(error('redis://::1')).toBe('Put an IPv6 host in [ ], and give one port.');
    expect(error('redis://host:6379:6380')).toBe('Put an IPv6 host in [ ], and give one port.');
    expect(error('redis://a%2Fb')).toBe('The host in the URL must not hold a /, an @ or a blank.');
    expect(error('redis://a%20b')).toBe('The host in the URL must not hold a /, an @ or a blank.');
  });

  it('decodes an IPv6 zone', () => {
    expect(ok('redis://[fe80::1%25eth0]:6379').fields.host).toBe('fe80::1%eth0');
  });

  it('a repeated option gives one note', () => {
    expect(ok('redis://h?timeout=1&timeout=2').notes).toEqual([
      "The URL's option timeout was not used. Set Connect timeout on the Advanced tab."
    ]);
  });

  it('a time option names the field that holds it', () => {
    expect(ok('redis://h?socket_timeout=5&connect_timeout=2').notes).toEqual([
      "The URL's option socket_timeout was not used. Set Command time limit on the Advanced tab.",
      "The URL's option connect_timeout was not used. Set Connect timeout on the Advanced tab."
    ]);
  });

  it('a user with no password says how to write a password alone', () => {
    const result = ok('redis://secret@h');
    expect(result.fields.username).toBe('secret');
    expect(result.notes).toEqual([
      'The URL names a user and no password. For a password alone, write :password@.'
    ]);
    expect(ok('redis://:pw@h').notes).toEqual([]);
  });
});

describe('redisUrlSummary', () => {
  it('shows the endpoint with no password', () => {
    expect(redisUrlSummary(ok('rediss://app:secret@cache.internal:6380/2').fields)).toBe(
      'rediss://app@cache.internal:6380/2'
    );
    expect(redisUrlSummary(ok('redis://:secret@[::1]').fields)).toBe('redis://[::1]');
  });
});

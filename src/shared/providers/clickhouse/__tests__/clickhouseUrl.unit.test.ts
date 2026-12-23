import { describe, expect, it } from 'bun:test';
import {
  defaultClickhousePort,
  parseClickhouseUrl
} from '@shared/providers/clickhouse/clickhouseUrl';

/**
 * ClickHouse's URL parser, used by the connection form's paste.
 */

describe('parseClickhouseUrl', () => {
  it('reads a clickhouse:// URL with a user, a password, a port, a database and secure', () => {
    expect(
      parseClickhouseUrl('clickhouse://ana:p%40ss@ch.example.com:9440/events?secure=true')
    ).toEqual({
      ok: true,
      fields: {
        host: 'ch.example.com',
        port: 9440,
        username: 'ana',
        password: 'p@ss',
        database: 'events',
        tlsMode: 'verify-system'
      }
    });
  });

  it('takes TLS from the scheme, and leaves the port to the TLS rule when none is given', () => {
    expect(parseClickhouseUrl('https://abc.clickhouse.cloud/')).toEqual({
      ok: true,
      fields: { host: 'abc.clickhouse.cloud', tlsMode: 'verify-system' }
    });
    expect(parseClickhouseUrl('http://[::1]:8123')).toEqual({
      ok: true,
      fields: { host: '::1', port: 8123, tlsMode: 'disable' }
    });
    expect(parseClickhouseUrl('clickhouse://localhost')).toEqual({
      ok: true,
      fields: { host: 'localhost' }
    });
    expect(parseClickhouseUrl('clickhouse://u:@h')).toEqual({
      ok: true,
      fields: { host: 'h', username: 'u', password: '' }
    });
    expect([
      defaultClickhousePort('disable'),
      defaultClickhousePort('verify-system'),
      defaultClickhousePort('verify-ca')
    ]).toEqual([8123, 8443, 8443]);
  });

  it('keeps brackets for IPv6 only, as PostgreSQL does, and refuses a zone', () => {
    expect(parseClickhouseUrl('clickhouse://[fe80::1]:9000')).toEqual({
      ok: true,
      fields: { host: 'fe80::1', port: 9000 }
    });
    // A zone can never be dialled, because the HTTP client's URL refuses it.
    expect(parseClickhouseUrl('clickhouse://[fe80::1%25eth0]:9000')).toEqual({
      ok: false,
      error: 'A zone in an IPv6 address is not supported.'
    });
    expect(parseClickhouseUrl('clickhouse://[localhost]:8123')).toEqual({
      ok: false,
      error: 'Brackets in the URL hold an IPv6 address only.'
    });
    expect(parseClickhouseUrl('clickhouse://[]:8123')).toEqual({
      ok: false,
      error: 'The URL must name a host.'
    });
    expect(parseClickhouseUrl('clickhouse://::1')).toEqual({
      ok: false,
      error: 'Put an IPv6 address in brackets, as in [::1]:8123.'
    });
  });

  it('refuses what the form cannot keep, and no error holds the password', () => {
    const cases = [
      'postgresql://u:secret@h/db',
      'clickhouse://u:secret@h/db?compress=1',
      'http://u:secret@h?secure=true',
      'https://u:secret@h?secure=false',
      'clickhouse://u:secret@h?secure=maybe',
      'clickhouse://u:secret@h:99999',
      'clickhouse://u:secret@h/a/b',
      'clickhouse://u:sec@ret@h/x/y@z',
      'clickhouse://u:secret@h#frag'
    ];
    for (const url of cases) {
      const result = parseClickhouseUrl(url);
      expect({ url, ok: result.ok }).toEqual({ url, ok: false });
      if (!result.ok) expect(result.error).not.toContain('secret');
    }
  });
});

import {
  type PostgresqlUrlFields,
  parsePostgresqlUrl,
  postgresqlUrlOf
} from '@shared/providers/postgresql/postgresqlUrl';
import { describe, expect, it } from 'vitest';

/**
 * The Paste URL parser. A refusal comes before any network access, and no error text holds the URL,
 * the user name or the password.
 */

function fields(url: string): PostgresqlUrlFields {
  const result = parsePostgresqlUrl(url);
  if (!result.ok) throw new Error(result.error);
  return result.fields;
}

function error(url: string): string {
  const result = parsePostgresqlUrl(url);
  if (result.ok) throw new Error('the URL was accepted');
  return result.error;
}

describe('parsePostgresqlUrl: what it reads', () => {
  it('reads both schemes, in any case', () => {
    expect(fields('postgresql://db.example.com')).toEqual({ host: 'db.example.com' });
    expect(fields('postgres://db.example.com')).toEqual({ host: 'db.example.com' });
    expect(fields('  POSTGRESQL://db.example.com  ')).toEqual({ host: 'db.example.com' });
  });

  it('takes the last @ as the end of the user part, so a password may hold an @', () => {
    expect(fields('postgresql://ann:p@ss@db.example.com/sales')).toEqual({
      host: 'db.example.com',
      username: 'ann',
      password: 'p@ss',
      database: 'sales'
    });
  });

  it('refuses sslrootcert=system and names what to do', () => {
    expect(error('postgresql://h?sslmode=verify-full&sslrootcert=system')).toBe(
      'sslrootcert=system is not supported. Remove it to use the default trusted roots.'
    );
  });

  it('reads the user, the password, the port and the database', () => {
    expect(fields('postgresql://ann:secret@db.example.com:6543/sales')).toEqual({
      host: 'db.example.com',
      port: 6543,
      username: 'ann',
      password: 'secret',
      database: 'sales'
    });
  });

  it('decodes percent-encoded user, password and database, and keeps their case', () => {
    expect(fields('postgresql://An%40n:p%3Aw%2Fd%20%25@h/Sales%2F2026%20Q1')).toEqual({
      host: 'h',
      username: 'An@n',
      password: 'p:w/d %',
      database: 'Sales/2026 Q1'
    });
  });

  it('tells an empty password from no password', () => {
    expect(fields('postgresql://ann:@h').password).toBe('');
    expect('password' in fields('postgresql://ann@h')).toBe(false);
  });

  it('reads a bracketed IPv6 address, with and without a port', () => {
    expect(fields('postgresql://[::1]:5433/db')).toEqual({
      host: '::1',
      port: 5433,
      database: 'db'
    });
    expect(fields('postgresql://u@[2001:db8::7]')).toEqual({ host: '2001:db8::7', username: 'u' });
  });

  it('reads the TLS options and the connect timeout in seconds', () => {
    expect(fields('postgresql://h?sslmode=require')).toEqual({ host: 'h', tlsMode: 'require' });
    expect(fields('postgresql://h?sslmode=disable').tlsMode).toBe('disable');
    expect(fields('postgresql://h?sslmode=verify-full&sslrootcert=C%3A%5Cca.crt')).toEqual({
      host: 'h',
      tlsMode: 'verify-full',
      caPath: 'C:\\ca.crt'
    });
    expect(fields('postgresql://h?connect_timeout=15').connectTimeoutMs).toBe(15_000);
  });

  it('a CA with no sslmode means verify-full', () => {
    expect(fields('postgresql://localhost?sslrootcert=/ca.crt').tlsMode).toBe('verify-full');
  });

  it('with no sslmode it names no TLS mode, so the host default applies', () => {
    expect('tlsMode' in fields('postgresql://localhost')).toBe(false);
  });

  it('accepts application_name and channel_binding=prefer, with a note for the first', () => {
    const result = parsePostgresqlUrl(
      'postgresql://h?application_name=psql&channel_binding=prefer'
    );
    expect(result).toEqual({
      ok: true,
      fields: { host: 'h' },
      notes: ['Monghoul sets its own application name, so the URL value is not used.']
    });
  });

  it('the fields go back to the same URL and read the same (round trip)', () => {
    const cases: PostgresqlUrlFields[] = [
      {
        host: 'db.example.com',
        port: 6543,
        username: 'An@n',
        password: 'p:w/d %',
        database: 'Sales/Q1'
      },
      { host: '::1', username: 'u', password: '' },
      {
        host: 'h',
        tlsMode: 'verify-full',
        caPath: 'C:\\certs\\ca.crt',
        connectTimeoutMs: 20_000
      },
      { host: 'h', tlsMode: 'require' }
    ];
    for (const value of cases) expect(fields(postgresqlUrlOf(value, true))).toEqual(value);
  });

  it('the summary URL holds no password', () => {
    const summary = postgresqlUrlOf(fields('postgresql://ann:Hunter2@h:5433/db'));
    expect(summary).toBe('postgresql://ann@h:5433/db');
  });
});

describe('parsePostgresqlUrl: what it refuses', () => {
  it('refuses another scheme', () => {
    expect(error('mongodb://h')).toBe('The URL must start with postgresql:// or postgres://.');
    expect(error('h:5432')).toBe('The URL must start with postgresql:// or postgres://.');
  });

  it('refuses an invalid port', () => {
    expect(error('postgresql://h:0')).toBe('The port in the URL must be from 1 to 65535.');
    expect(error('postgresql://h:65536')).toBe('The port in the URL must be from 1 to 65535.');
    expect(error('postgresql://h:54x')).toBe('The port in the URL is not a number.');
  });

  it('refuses an invalid connect timeout', () => {
    expect(error('postgresql://h?connect_timeout=0')).toBe(
      'The connect_timeout in the URL must be from 1 to 120 seconds.'
    );
    expect(error('postgresql://h?connect_timeout=121')).toBe(
      'The connect_timeout in the URL must be from 1 to 120 seconds.'
    );
    expect(error('postgresql://h?connect_timeout=1.5')).toBe(
      'The connect_timeout in the URL is not a whole number of seconds.'
    );
  });

  it('refuses conflicting TLS inputs: a CA with require or disable', () => {
    expect(error('postgresql://h?sslmode=require&sslrootcert=/ca.crt')).toBe(
      'sslrootcert needs sslmode=verify-full: sslmode=require does not check the certificate.'
    );
    expect(error('postgresql://h?sslrootcert=/ca.crt&sslmode=disable')).toBe(
      'sslrootcert needs sslmode=verify-full: sslmode=disable does not check the certificate.'
    );
  });

  it('refuses an sslmode the form does not have, with a hint', () => {
    expect(error('postgresql://h?sslmode=prefer')).toBe(
      'sslmode=prefer is not supported. Use require for an encrypted connection, or disable for none.'
    );
    expect(error('postgresql://h?sslmode=verify-ca')).toBe(
      'sslmode=verify-ca is not supported. Use verify-full, which also checks the host name.'
    );
    expect(error('postgresql://h?sslmode=Hunter2')).toBe(
      'The sslmode in the URL is not disable, require or verify-full.'
    );
  });

  it('refuses channel_binding=require and disable by name', () => {
    expect(error('postgresql://h?channel_binding=require')).toBe(
      'channel_binding=require is not supported: the driver cannot enforce it.'
    );
    expect(error('postgresql://h?channel_binding=disable')).toBe(
      'Only channel_binding=prefer is supported. Monghoul uses channel binding when the server offers it.'
    );
    expect(error('postgresql://h?channel_binding=Hunter2')).toBe(
      'Only channel_binding=prefer is supported. Monghoul uses channel binding when the server offers it.'
    );
  });

  it('refuses an option it cannot keep, by name, and does not drop it', () => {
    expect(error('postgresql://h?options=-c%20search_path%3Dx')).toBe(
      'The option options is not supported. Set server options on the role or the database instead.'
    );
    expect(error('postgresql://h?service=prod')).toBe(
      'The option service is not supported. Enter the connection fields instead of a service name.'
    );
    expect(error('postgresql://h?target_session_attrs=read-write')).toBe(
      'The option target_session_attrs is not supported. Monghoul connects to one host.'
    );
    expect(error('postgresql://h?keepalives=1')).toBe('The option keepalives is not supported.');
  });

  it('refuses a host list, a socket path, a missing host and a repeated option', () => {
    expect(error('postgresql://a:5432,b:5432/db')).toBe(
      'The URL names more than one host. Monghoul connects to one host.'
    );
    expect(error('postgresql://%2Fvar%2Frun%2Fpostgresql/db')).toBe(
      'A Unix socket path is not supported. Enter a host name.'
    );
    expect(error('postgresql:///db')).toBe('The URL names no host.');
    expect(error('postgresql://h?sslmode=require&sslmode=disable')).toBe(
      'The URL gives the option sslmode more than one time.'
    );
  });

  it('refuses a NUL in an identifier, and a broken percent encoding', () => {
    expect(error('postgresql://a%00b@h')).toBe(
      'The user name in the URL must not contain a NUL character.'
    );
    expect(error('postgresql://h/db%00')).toBe(
      'The database in the URL must not contain a NUL character.'
    );
    expect(error('postgresql://u:p%zz@h')).toBe(
      'The password in the URL has an invalid percent encoding.'
    );
  });

  it('refuses a broken IPv6 address and a fragment', () => {
    expect(error('postgresql://[::1/db')).toBe(
      'The IPv6 address in the URL has no closing bracket.'
    );
    expect(error('postgresql://[::1]x/db')).toBe('The URL has text after the IPv6 address.');
    expect(error('postgresql://h/db#x')).toBe('The URL must not have a # part.');
  });

  it('no error holds the user name or the password', () => {
    const urls = [
      'postgresql://Ann:Hunter2@h:0',
      'postgresql://Ann:Hunter2@h?sslmode=prefer',
      'postgresql://Ann:Hunter2@h?options=x',
      'postgresql://Ann:Hunter2@a,b',
      'postgresql://Ann:Hunter2%zz@h'
    ];
    for (const url of urls) {
      const text = error(url);
      expect(text).not.toContain('Hunter2');
      expect(text).not.toContain('Ann');
    }
  });
});

describe('no password part in an error or a field', () => {
  const SECRET = 'Zq9secretX';

  it('refuses an @ after the first /, ? or # with one fixed message', () => {
    for (const url of [
      `postgres://ann:?${SECRET}@db.example.com/app`,
      `postgres://ann:1234?${SECRET}@db.example.com/app`,
      `postgres://ann:?${SECRET}=%zz@db.example.com`,
      `postgres://ann:12/${SECRET}@db.example.com`,
      `postgres://ann:abc/${SECRET}@db.example.com`,
      `postgres://ann:ab#${SECRET}@db.example.com`
    ]) {
      const message = error(url);
      expect(message).toBe('Percent-encode @, :, /, ? and # in the user name and the password.');
      expect(message).not.toContain(SECRET);
    }
  });

  it('still reads an encoded /, ? and @ in the password', () => {
    expect(fields('postgres://ann:a%2Fb%3Fc%40d@db.example.com/app')).toMatchObject({
      password: 'a/b?c@d',
      host: 'db.example.com',
      database: 'app'
    });
  });

  it('refuses the names of built-in object keys as modes and options', () => {
    for (const value of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      expect(error(`postgresql://h?sslmode=${value}`)).toBe(
        'The sslmode in the URL is not disable, require or verify-full.'
      );
    }
    expect(error('postgresql://h?constructor=1')).toBe('The option constructor is not supported.');
    expect(error('postgresql://h?constructor=1')).not.toContain('function');
  });
});

describe('host edge cases', () => {
  it('refuses an IPv6 address with no brackets', () => {
    expect(error('postgresql://::1/db')).toBe('Put an IPv6 address in brackets, as in [::1]:5432.');
    expect(error('postgresql://fe80::1:5432/db')).toBe(
      'Put an IPv6 address in brackets, as in [::1]:5432.'
    );
    expect(fields('postgresql://[::1]:5432/db')).toMatchObject({ host: '::1', port: 5432 });
  });

  it('refuses a host list with an encoded comma', () => {
    expect(error('postgresql://a%2Cb/db')).toBe(
      'The URL names more than one host. Monghoul connects to one host.'
    );
  });
});

describe('IPv6 zone, bracket and password edge cases', () => {
  it('decodes an IPv6 zone in brackets, and the URL of the fields reads back to it', () => {
    const zoned = fields('postgresql://[fe80::1%25eth0]:5433/db');
    expect(zoned).toMatchObject({ host: 'fe80::1%eth0', port: 5433 });
    expect(postgresqlUrlOf(zoned)).toBe('postgresql://[fe80::1%25eth0]:5433/db');
    expect(fields(postgresqlUrlOf(zoned))).toEqual(zoned);
  });

  it('refuses a host name in brackets', () => {
    expect(error('postgresql://[localhost]:5432/db')).toBe(
      'Brackets in the URL hold an IPv6 address only.'
    );
  });

  it('keeps a password with no user name', () => {
    const value = fields('postgresql://:Hunter2@h/db');
    expect(value).toEqual({ host: 'h', password: 'Hunter2', database: 'db' });
    expect(fields(postgresqlUrlOf(value, true))).toEqual(value);
    // The summary still holds no password, and no empty user part.
    expect(postgresqlUrlOf(value)).toBe('postgresql://h/db');
  });
});

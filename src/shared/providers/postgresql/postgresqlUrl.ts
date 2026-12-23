/**
 * The Paste URL parser of the PostgreSQL connection form. It reads a `postgres://` or
 * `postgresql://` URL into form fields, and refuses what the form cannot keep by name, before any
 * network access. After a parse the form is the only source: the URL is not kept.
 *
 * No error text holds the URL, a user name or a password. An option's value is named only when it
 * is a fixed word (`sslmode=prefer`).
 */

import type { PostgresqlTlsMode } from './postgresqlConfig';
import { PG_CONNECT_TIMEOUT_MS, PG_PORT } from './postgresqlLimits';

/** The form fields a URL gives. A field the URL does not name is absent. */
export interface PostgresqlUrlFields {
  host: string;
  port?: number;
  database?: string;
  username?: string;
  /** Absent when the URL has no `:` after the user; empty for `user:@host`. */
  password?: string;
  /** Absent when the URL has no `sslmode` and no `sslrootcert`: the host's default applies. */
  tlsMode?: PostgresqlTlsMode;
  caPath?: string;
  connectTimeoutMs?: number;
}

export type PostgresqlUrlResult =
  | {
      ok: true;
      fields: PostgresqlUrlFields;
      /** Facts the form shows after Apply, such as an `application_name` it does not use. */
      notes: string[];
    }
  | { ok: false; error: string };

const SCHEMES = ['postgresql://', 'postgres://'];
const NUL = '\u0000';

/** Options the form cannot keep, with what to do instead. */
const REFUSED_OPTIONS: Record<string, string> = {
  options: 'Set server options on the role or the database instead.',
  service: 'Enter the connection fields instead of a service name.',
  target_session_attrs: 'Monghoul connects to one host.',
  load_balance_hosts: 'Monghoul connects to one host.',
  sslcert: 'Client certificates are not supported.',
  sslkey: 'Client certificates are not supported.',
  sslpassword: 'Client certificates are not supported.',
  passfile: 'Enter the password in the form.',
  host: 'Put the host in the main part of the URL.',
  hostaddr: 'Put the host in the main part of the URL.',
  port: 'Put the port in the main part of the URL.',
  dbname: 'Put the database in the path of the URL.',
  user: 'Put the user name in the main part of the URL.',
  password: 'Put the password in the main part of the URL, or enter it in the form.'
};

/** The `sslmode` values the form has, and the hint for each libpq value it does not have. */
const SSL_MODES: Record<string, PostgresqlTlsMode> = {
  disable: 'disable',
  require: 'require',
  'verify-full': 'verify-full'
};
const SSL_MODE_HINTS: Record<string, string> = {
  prefer: 'Use require for an encrypted connection, or disable for none.',
  allow: 'Use require for an encrypted connection, or disable for none.',
  'verify-ca': 'Use verify-full, which also checks the host name.'
};

class UrlError extends Error {}

function fail(message: string): never {
  throw new UrlError(message);
}

/** Percent-decodes one part of the URL; `what` names the part in an error. */
function decode(value: string, what: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    fail(`The ${what} in the URL has an invalid percent encoding.`);
  }
  if (decoded.includes(NUL)) fail(`The ${what} in the URL must not contain a NUL character.`);
  return decoded;
}

/** True when `scheme` starts the text, in any case. */
function schemeOf(text: string): string | undefined {
  const lower = text.slice(0, 13).toLowerCase();
  return SCHEMES.find((scheme) => lower.startsWith(scheme));
}

function parseHostPort(authority: string): { host: string; port?: number } {
  if (authority.includes(','))
    fail('The URL names more than one host. Monghoul connects to one host.');
  let host: string;
  let portText: string | undefined;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close === -1) fail('The IPv6 address in the URL has no closing bracket.');
    // A zone is percent-encoded (`[fe80::1%25eth0]`): the host is the decoded text.
    host = decode(authority.slice(1, close), 'host');
    const rest = authority.slice(close + 1);
    if (rest !== '' && !rest.startsWith(':')) fail('The URL has text after the IPv6 address.');
    portText = rest === '' ? undefined : rest.slice(1);
    if (host === '') fail('The URL names no host.');
    // Brackets hold an IPv6 address only: `[localhost]` is no host name.
    if (!host.includes(':')) fail('Brackets in the URL hold an IPv6 address only.');
  } else {
    const colon = authority.lastIndexOf(':');
    host = decode(colon === -1 ? authority : authority.slice(0, colon), 'host');
    portText = colon === -1 ? undefined : authority.slice(colon + 1);
    if (host === '') fail('The URL names no host.');
    // An IPv6 address needs brackets: `::1` would read as the host `:` and the port 1.
    if (host.includes(':')) fail('Put an IPv6 address in brackets, as in [::1]:5432.');
    // A percent-encoded comma is a host list too.
    if (host.includes(','))
      fail('The URL names more than one host. Monghoul connects to one host.');
    if (host.startsWith('/')) fail('A Unix socket path is not supported. Enter a host name.');
  }
  if (portText === undefined || portText === '') return { host };
  if (!/^\d+$/.test(portText)) fail('The port in the URL is not a number.');
  const port = Number(portText);
  if (port < PG_PORT.min || port > PG_PORT.max) {
    fail(`The port in the URL must be from ${PG_PORT.min} to ${PG_PORT.max}.`);
  }
  return { host, port };
}

function parseQuery(query: string, fields: PostgresqlUrlFields, notes: string[]): void {
  const seen = new Set<string>();
  let sslmode: string | undefined;
  for (const pair of query.split('&')) {
    if (pair === '') continue;
    const equals = pair.indexOf('=');
    const key = decode(equals === -1 ? pair : pair.slice(0, equals), 'option name');
    const value = decode(equals === -1 ? '' : pair.slice(equals + 1), `value of ${key}`);
    if (seen.has(key)) fail(`The URL gives the option ${key} more than one time.`);
    seen.add(key);
    switch (key) {
      case 'sslmode': {
        const mode = Object.hasOwn(SSL_MODES, value) ? SSL_MODES[value] : undefined;
        if (!mode) {
          const hint = Object.hasOwn(SSL_MODE_HINTS, value) ? SSL_MODE_HINTS[value] : undefined;
          fail(
            hint
              ? `sslmode=${value} is not supported. ${hint}`
              : 'The sslmode in the URL is not disable, require or verify-full.'
          );
        }
        sslmode = value;
        fields.tlsMode = mode;
        break;
      }
      case 'sslrootcert':
        if (value === '') fail('The sslrootcert in the URL is empty.');
        if (value === 'system') {
          fail('sslrootcert=system is not supported. Remove it to use the default trusted roots.');
        }
        fields.caPath = value;
        break;
      case 'connect_timeout': {
        if (!/^\d+$/.test(value))
          fail('The connect_timeout in the URL is not a whole number of seconds.');
        const ms = Number(value) * 1000;
        if (ms < PG_CONNECT_TIMEOUT_MS.min || ms > PG_CONNECT_TIMEOUT_MS.max) {
          fail(
            `The connect_timeout in the URL must be from ${PG_CONNECT_TIMEOUT_MS.min / 1000} to ${
              PG_CONNECT_TIMEOUT_MS.max / 1000
            } seconds.`
          );
        }
        fields.connectTimeoutMs = ms;
        break;
      }
      case 'application_name':
        notes.push('Monghoul sets its own application name, so the URL value is not used.');
        break;
      case 'channel_binding':
        // The connection uses channel binding when the server offers it, which is libpq's
        // `prefer`. `pg` cannot enforce `require`, and the profile has no off switch.
        if (value === 'require') {
          fail('channel_binding=require is not supported: the driver cannot enforce it.');
        }
        if (value !== 'prefer') {
          fail(
            'Only channel_binding=prefer is supported. Monghoul uses channel binding when the server offers it.'
          );
        }
        break;
      default: {
        const hint = Object.hasOwn(REFUSED_OPTIONS, key) ? REFUSED_OPTIONS[key] : undefined;
        fail(
          hint
            ? `The option ${key} is not supported. ${hint}`
            : `The option ${key} is not supported.`
        );
      }
    }
  }
  // A CA means verify-full: with no sslmode it sets the mode, and it refuses another.
  if (fields.caPath !== undefined) {
    if (sslmode === undefined) fields.tlsMode = 'verify-full';
    else if (fields.tlsMode !== 'verify-full') {
      fail(
        `sslrootcert needs sslmode=verify-full: sslmode=${sslmode} does not check the certificate.`
      );
    }
  }
}

/** Reads a pasted URL into form fields, or the reason it cannot. */
export function parsePostgresqlUrl(input: string): PostgresqlUrlResult {
  try {
    const text = input.trim();
    const scheme = schemeOf(text);
    if (!scheme) fail('The URL must start with postgresql:// or postgres://.');
    let rest = text.slice(scheme.length);
    // The user part ends at the last @. An @ after the first /, ? or # means one of them is
    // unencoded in the user name or the password, and a split there would move a part of the
    // password into the path or the query, and so into an error or a field.
    const firstBreak = rest.search(/[/?#]/);
    if (firstBreak !== -1 && rest.indexOf('@', firstBreak) !== -1) {
      fail('Percent-encode @, :, /, ? and # in the user name and the password.');
    }
    if (rest.includes('#')) fail('The URL must not have a # part.');
    const queryStart = rest.indexOf('?');
    const query = queryStart === -1 ? '' : rest.slice(queryStart + 1);
    rest = queryStart === -1 ? rest : rest.slice(0, queryStart);
    const pathStart = rest.indexOf('/');
    const path = pathStart === -1 ? '' : rest.slice(pathStart + 1);
    const authority = pathStart === -1 ? rest : rest.slice(0, pathStart);
    const at = authority.lastIndexOf('@');
    const userInfo = at === -1 ? undefined : authority.slice(0, at);
    const fields: PostgresqlUrlFields = parseHostPort(
      at === -1 ? authority : authority.slice(at + 1)
    );
    if (userInfo !== undefined) {
      const colon = userInfo.indexOf(':');
      const user = decode(colon === -1 ? userInfo : userInfo.slice(0, colon), 'user name');
      if (user !== '') fields.username = user;
      if (colon !== -1) fields.password = decode(userInfo.slice(colon + 1), 'password');
    }
    if (path.includes('/')) fail('The database in the URL must not contain an unencoded /.');
    const database = decode(path, 'database');
    if (database !== '') fields.database = database;
    const notes: string[] = [];
    parseQuery(query, fields, notes);
    return { ok: true, fields, notes };
  } catch (error) {
    if (error instanceof UrlError) return { ok: false, error: error.message };
    throw error;
  }
}

/**
 * The URL of the fields. Without `password` it holds no credential, so the form can show it as
 * the endpoint summary after Apply. With one, it is the input of the round-trip case.
 */
export function postgresqlUrlOf(fields: PostgresqlUrlFields, withPassword = false): string {
  // An IPv6 zone's `%` is encoded, so the URL reads back to the same host.
  const host = fields.host.includes(':')
    ? `[${fields.host.replaceAll('%', '%25')}]`
    : encodeURIComponent(fields.host);
  // A password with no user is `:password@`.
  const password = withPassword && fields.password !== undefined;
  let userInfo = '';
  if (fields.username !== undefined || password) {
    userInfo = encodeURIComponent(fields.username ?? '');
    if (password) userInfo += `:${encodeURIComponent(fields.password ?? '')}`;
    userInfo += '@';
  }
  const port = fields.port === undefined ? '' : `:${fields.port}`;
  const database = fields.database === undefined ? '' : `/${encodeURIComponent(fields.database)}`;
  const query: string[] = [];
  if (fields.tlsMode !== undefined) query.push(`sslmode=${fields.tlsMode}`);
  if (fields.caPath !== undefined) query.push(`sslrootcert=${encodeURIComponent(fields.caPath)}`);
  if (fields.connectTimeoutMs !== undefined) {
    query.push(`connect_timeout=${Math.round(fields.connectTimeoutMs / 1000)}`);
  }
  return `postgresql://${userInfo}${host}${port}${database}${query.length ? `?${query.join('&')}` : ''}`;
}

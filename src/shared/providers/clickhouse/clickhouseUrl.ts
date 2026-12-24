/**
 * The Paste URL parser of the ClickHouse connection form. It reads a `clickhouse://`, `http://` or `https://` URL
 * into form fields, before any network access, and refuses what the form cannot keep by name.
 * After a parse the form is the only source: the URL is not kept, and the password goes only into
 * the form's secret intent.
 *
 * TLS: `https://`, or `secure=true` (`1`), is `verify-system`; `http://`, or `secure=false` (`0`),
 * is `disable`; a `clickhouse://` URL with no `secure` leaves the form's TLS as it is. A URL with no
 * port leaves the port to the TLS rule (8123, 8443). No error text holds the URL, a user name or a
 * password.
 */
import type { ClickhouseTlsMode } from './clickhouseConfig';
import { CH_PORT } from './clickhouseLimits';

/** The form fields a URL gives. A field the URL does not name is absent. */
interface ClickhouseUrlFields {
  host: string;
  port?: number;
  database?: string;
  username?: string;
  /** Absent when the URL has no `:` after the user; empty for `user:@host`. */
  password?: string;
  tlsMode?: ClickhouseTlsMode;
}

export type ClickhouseUrlResult =
  { ok: true; fields: ClickhouseUrlFields } | { ok: false; error: string };

class UrlError extends Error {}

function fail(message: string): never {
  throw new UrlError(message);
}

function decode(text: string, what: string): string {
  try {
    const value = decodeURIComponent(text);
    if (value.includes('\u0000')) fail(`The ${what} in the URL must not hold a NUL character.`);
    return value;
  } catch (error) {
    if (error instanceof UrlError) throw error;
    return fail(`The ${what} in the URL is not percent-encoded correctly.`);
  }
}

function hostPort(text: string): { host: string; port?: number } {
  let host: string;
  let portText: string | undefined;
  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close === -1) fail('The IPv6 host in the URL has no closing ].');
    host = decode(text.slice(1, close), 'host');
    // A zone (`[fe80::1%25eth0]`) can never be dialled: the HTTP client puts the host in a URL,
    // and a URL refuses any zone.
    if (host.includes('%')) fail('A zone in an IPv6 address is not supported.');
    const after = text.slice(close + 1);
    if (after !== '' && !after.startsWith(':')) fail('Put the port after the IPv6 host and a :.');
    portText = after === '' ? undefined : after.slice(1);
    if (host === '') fail('The URL must name a host.');
    // Brackets hold an IPv6 address only: `[localhost]` is no host name.
    if (!host.includes(':')) fail('Brackets in the URL hold an IPv6 address only.');
  } else {
    const colon = text.lastIndexOf(':');
    host = colon === -1 ? text : text.slice(0, colon);
    portText = colon === -1 ? undefined : text.slice(colon + 1);
    host = decode(host, 'host');
    // An IPv6 address needs brackets: `::1` would read as the host `:` and the port 1.
    if (host.includes(':')) fail('Put an IPv6 address in brackets, as in [::1]:8123.');
  }
  if (host === '') fail('The URL must name a host.');
  if (portText === undefined || portText === '') return { host };
  if (!/^\d{1,5}$/.test(portText)) fail('The port in the URL must be a number.');
  const port = Number(portText);
  if (port < CH_PORT.min || port > CH_PORT.max)
    fail(`The port must be ${CH_PORT.min} to ${CH_PORT.max}.`);
  return { host, port };
}

/** Reads a pasted URL into form fields, or the reason it cannot. */
export function parseClickhouseUrl(input: string): ClickhouseUrlResult {
  try {
    const text = input.trim();
    const scheme = /^(clickhouse|https?):\/\//i.exec(text)?.[1]?.toLowerCase();
    if (!scheme) fail('The URL must start with clickhouse://, http:// or https://.');
    let rest = text.slice(text.indexOf('//') + 2);
    // As PostgreSQL's parser: an @ after the first /, ? or # means an unencoded one in the
    // user name or the password, and a split there would move a part of the password elsewhere.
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
    const fields: ClickhouseUrlFields = hostPort(at === -1 ? authority : authority.slice(at + 1));
    if (at !== -1) {
      const userInfo = authority.slice(0, at);
      const colon = userInfo.indexOf(':');
      const user = decode(colon === -1 ? userInfo : userInfo.slice(0, colon), 'user name');
      if (user !== '') fields.username = user;
      if (colon !== -1) fields.password = decode(userInfo.slice(colon + 1), 'password');
    }
    const trimmedPath = path.replace(/\/$/, '');
    if (trimmedPath.includes('/')) fail('The database in the URL must not contain an unencoded /.');
    const database = decode(trimmedPath, 'database');
    if (database !== '') fields.database = database;
    if (scheme === 'https') fields.tlsMode = 'verify-system';
    if (scheme === 'http') fields.tlsMode = 'disable';
    for (const pair of query === '' ? [] : query.split('&')) {
      const eq = pair.indexOf('=');
      const name = decode(eq === -1 ? pair : pair.slice(0, eq), 'option name');
      const value = eq === -1 ? '' : decode(pair.slice(eq + 1), 'option value').toLowerCase();
      if (name !== 'secure')
        fail(`The option ${name} is not one the form keeps. Enter it in the form.`);
      if (value === 'true' || value === '1') {
        if (scheme === 'http') fail('An http:// URL cannot be secure=true. Use https://.');
        fields.tlsMode = 'verify-system';
      } else if (value === 'false' || value === '0') {
        if (scheme === 'https') fail('An https:// URL cannot be secure=false. Use http://.');
        fields.tlsMode = 'disable';
      } else {
        fail('secure must be true or false.');
      }
    }
    return { ok: true, fields };
  } catch (error) {
    if (error instanceof UrlError) return { ok: false, error: error.message };
    throw error;
  }
}

/** The port a profile takes when the user typed none: 8123 plain, 8443 with TLS. */
export function defaultClickhousePort(tlsMode: ClickhouseTlsMode): number {
  return tlsMode === 'disable' ? CH_PORT.http : CH_PORT.https;
}

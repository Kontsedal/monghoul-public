/**
 * The Redis connection form's Paste URL parser: `redis://` or `rediss://` into form fields, with no
 * network access, refusing by name what the form cannot keep. The URL is not kept, and the password
 * goes only into the secret intent.
 * - `rediss://` is TLS with system CAs (an existing CA mode is kept, `applyRedisUrl`); `redis://`
 *   no TLS.
 * - `user:password@` sets both, `:password@` is the `default` user's password (user empty), `user@`
 *   the user only; no user part leaves both fields.
 * - The path is the database index (`/3`); `/` or none leaves it.
 * - Query options are not kept; they go to the notes under the summary.
 * - Sentinel and socket URLs are refused by name; no error text holds the URL, user or password.
 */
import type { RedisTlsMode } from './redisConfig';
import { RD_DATABASE, RD_PORT } from './redisLimits';

/** The form fields a URL gives. A field the URL does not name is absent. */
export interface RedisUrlFields {
  host: string;
  port?: number;
  database?: number;
  /** Empty for `:password@`, the `default` user. */
  username?: string;
  /** Absent when the URL has no `:` after the user. */
  password?: string;
  tlsMode: Extract<RedisTlsMode, 'disable' | 'verify-system'>;
}

export type RedisUrlResult =
  { ok: true; fields: RedisUrlFields; notes: string[] } | { ok: false; error: string };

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
    // An IPv6 zone is percent-encoded: `[fe80::1%25eth0]`.
    host = decode(text.slice(1, close), 'host');
    const after = text.slice(close + 1);
    if (after !== '' && !after.startsWith(':')) fail('Put the port after the IPv6 host and a :.');
    portText = after === '' ? undefined : after.slice(1);
  } else {
    const colon = text.lastIndexOf(':');
    host = colon === -1 ? text : text.slice(0, colon);
    portText = colon === -1 ? undefined : text.slice(colon + 1);
    host = decode(host, 'host');
    // A second : means an IPv6 host with no brackets, or two ports.
    if (host.includes(':')) fail('Put an IPv6 host in [ ], and give one port.');
  }
  if (host === '') fail('The URL must name a host.');
  if (/[/\s@]/.test(host)) fail('The host in the URL must not hold a /, an @ or a blank.');
  if (portText === undefined || portText === '') return { host };
  if (!/^\d{1,5}$/.test(portText)) fail('The port in the URL must be a number.');
  const port = Number(portText);
  if (port < RD_PORT.min || port > RD_PORT.max) {
    fail(`The port must be ${RD_PORT.min} to ${RD_PORT.max}.`);
  }
  return { host, port };
}

/** Reads a pasted URL into form fields, or the reason it cannot. */

/** The form's field for a URL option it has one for. */
const OPTION_FIELDS: Readonly<Record<string, string>> = {
  timeout: 'Connect timeout on the Advanced tab',
  connect_timeout: 'Connect timeout on the Advanced tab',
  socket_timeout: 'Command time limit on the Advanced tab'
};

/** The note for a URL option the form does not take from the URL. */
function optionNote(name: string): string {
  const field = OPTION_FIELDS[name];
  return field
    ? `The URL's option ${name} was not used. Set ${field}.`
    : `The URL's option ${name} was not used. Set it in the form.`;
}

export function parseRedisUrl(input: string): RedisUrlResult {
  try {
    const text = input.trim();
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
    if (scheme === 'redis+sentinel' || scheme === 'redis-sentinel') {
      fail('Redis Sentinel is not supported in this version. Paste the URL of the primary.');
    }
    if (scheme === 'unix' || scheme === 'redis+socket') {
      fail('A Unix socket is not supported. Paste a redis:// URL with a host and a port.');
    }
    if (scheme !== 'redis' && scheme !== 'rediss') {
      fail('The URL must start with redis:// or rediss://.');
    }
    let rest = text.slice(text.indexOf('//') + 2);
    // An @ after the first /, ? or # means an unencoded one in the user name or the password, and
    // a split there would move a part of the password elsewhere.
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
    const notesFirst: string[] = [];
    const fields: RedisUrlFields = {
      ...hostPort(at === -1 ? authority : authority.slice(at + 1)),
      tlsMode: scheme === 'rediss' ? 'verify-system' : 'disable'
    };
    if (at !== -1) {
      const userInfo = authority.slice(0, at);
      const colon = userInfo.indexOf(':');
      fields.username = decode(colon === -1 ? userInfo : userInfo.slice(0, colon), 'user name');
      if (colon !== -1) fields.password = decode(userInfo.slice(colon + 1), 'password');
      // Some tools read `redis://secret@host` as a password; this URL form names a user,
      // and the note says how to write a password alone.
      else if (fields.username !== '') {
        notesFirst.push(
          'The URL names a user and no password. For a password alone, write :password@.'
        );
      }
    }
    const database = path.replace(/\/$/, '');
    if (database !== '') {
      if (!/^\d{1,5}$/.test(database)) fail('The path of the URL must be a database number.');
      const index = Number(database);
      if (index > RD_DATABASE.max)
        fail(`The database must be ${RD_DATABASE.min} to ${RD_DATABASE.max}.`);
      fields.database = index;
    }
    const notes = new Set<string>(notesFirst);
    for (const pair of query === '' ? [] : query.split('&')) {
      const eq = pair.indexOf('=');
      const name = decode(eq === -1 ? pair : pair.slice(0, eq), 'option name');
      if (name !== '') notes.add(optionNote(name));
    }
    return { ok: true, fields, notes: [...notes] };
  } catch (error) {
    if (error instanceof UrlError) return { ok: false, error: error.message };
    throw error;
  }
}

/** The URL the form shows after Apply, with no password. */
export function redisUrlSummary(fields: RedisUrlFields): string {
  const scheme = fields.tlsMode === 'disable' ? 'redis' : 'rediss';
  const user =
    fields.username !== undefined && fields.username !== ''
      ? `${encodeURIComponent(fields.username)}@`
      : '';
  const host = fields.host.includes(':') ? `[${fields.host}]` : fields.host;
  const port = fields.port === undefined ? '' : `:${fields.port}`;
  const database = fields.database === undefined ? '' : `/${fields.database}`;
  return `${scheme}://${user}${host}${port}${database}`;
}

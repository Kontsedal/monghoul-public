/**
 * Whether two MongoDB URIs address the same endpoint as the same user. In `shared/` because both
 * sides need the same answer: the sidecar's rule 1c refuses to carry a stored password to a
 * repointed server, and the renderer's `buildConnectionData` refuses to send it there for a Test,
 * which rule 1c cannot reach.
 *
 * The same endpoint means the same scheme, username and host section; not the password, database or
 * options. The comparison normalises the default port (`27017`), host case (DNS is
 * case-insensitive) and seed order (a seed list is a set), because rule 1c deletes a stored
 * password on "different". The username is compared as typed: usernames are case-sensitive.
 */

/** The port the driver assumes when a `mongodb://` URI names none. */
const DEFAULT_PORT = '27017';

const SRV_SCHEME = 'mongodb+srv://';

/** Where the authority section ends: the first `/`, `?` or `#` after the scheme. */
export function authorityEnd(rest: string): number {
  let end = rest.length;
  for (const ch of ['/', '?', '#']) {
    const index = rest.indexOf(ch);
    if (index !== -1 && index < end) end = index;
  }
  return end;
}

export interface UriParts {
  scheme: string;
  userInfo: string;
  /** Everything from the `@` onwards, or the whole authority when there is no `@`. */
  tail: string;
}

export function splitUri(uri: string): UriParts | null {
  const schemeEnd = uri.indexOf('://');
  if (schemeEnd === -1) return null;

  const scheme = uri.slice(0, schemeEnd + 3);
  const rest = uri.slice(schemeEnd + 3);
  const end = authorityEnd(rest);

  // The LAST `@` in the authority, because a percent-encoded one is legal inside a password and
  // a bare one is what a user who did not encode theirs will have typed.
  const at = rest.lastIndexOf('@', end - 1);
  if (at === -1) return { scheme, userInfo: '', tail: rest };

  return { scheme, userInfo: rest.slice(0, at), tail: rest.slice(at) };
}

/** The username half of a userinfo section, or the whole of it when there is no password. */
function usernameOf(userInfo: string): string {
  const colon = userInfo.indexOf(':');
  return colon === -1 ? userInfo : userInfo.slice(0, colon);
}

/**
 * Add the default port to a host that names none. An IPv6 literal has colons inside its brackets,
 * so the port is looked for after the `]`. A unix socket path gets a port too, which is harmless:
 * both sides get the same treatment.
 */
function withDefaultPort(host: string): string {
  if (host === '') return host;
  const bracketEnd = host.startsWith('[') ? host.indexOf(']') : -1;
  const portSection = bracketEnd === -1 ? host : host.slice(bracketEnd);
  return portSection.includes(':') ? host : `${host}:${DEFAULT_PORT}`;
}

/** The host section of an authority, without the database or the options. */
function authorityHost(rest: string): string {
  return rest.slice(0, authorityEnd(rest));
}

function normalizeHosts(hosts: string, isSrv: boolean): string {
  return hosts
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host !== '')
    .map((host) => (isSrv ? host : withDefaultPort(host)))
    .sort()
    .join(',');
}

export function sameEndpoint(a: string, b: string): boolean {
  const left = splitUri(a);
  const right = splitUri(b);
  // Nothing this can parse. Fall back to an exact comparison rather than guessing, which answers
  // "the same" only for two identical strings.
  if (!left || !right) return a === b;

  const scheme = (parts: UriParts): string => parts.scheme.toLowerCase();
  if (scheme(left) !== scheme(right)) return false;
  if (usernameOf(left.userInfo) !== usernameOf(right.userInfo)) return false;

  // `tail` starts at the `@` when there is userinfo, so the host section is what follows it.
  const authority = (parts: UriParts): string =>
    parts.userInfo === '' ? parts.tail : parts.tail.slice(1);
  const isSrv = scheme(left) === SRV_SCHEME;

  return (
    normalizeHosts(authorityHost(authority(left)), isSrv) ===
    normalizeHosts(authorityHost(authority(right)), isSrv)
  );
}

/**
 * Take the password out of a URI.
 *
 * Returns the sanitised URI and the password it removed. A URI with no userinfo, or with a
 * username and no password, comes back unchanged with `password: undefined` — those are already
 * in the shape this wants.
 */
export function stripUriPassword(uri: string): { uri: string; password?: string } {
  const parts = splitUri(uri);
  if (!parts || parts.userInfo === '') return { uri };

  const colon = parts.userInfo.indexOf(':');
  if (colon === -1) return { uri };

  const username = parts.userInfo.slice(0, colon);
  const encoded = parts.userInfo.slice(colon + 1);
  if (encoded === '') return { uri: `${parts.scheme}${username}${parts.tail}` };

  let password: string;
  try {
    password = decodeURIComponent(encoded);
  } catch {
    // A malformed escape — `%ZZ`, or a bare `%` in a password the user never encoded. Keep the
    // raw text rather than lose the password.
    //
    // The URI does NOT come back byte for byte: `injectUriPassword` re-encodes, so `100%sure`
    // is stored as typed and written back as `100%25sure`. That is the correct direction. The
    // driver percent-decodes the userinfo, so the reinjected form is what actually hands it the
    // password the user meant, while the original would have failed to parse.
    password = encoded;
  }

  return { uri: `${parts.scheme}${username}${parts.tail}`, password };
}

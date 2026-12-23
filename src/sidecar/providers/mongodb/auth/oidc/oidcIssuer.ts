/**
 * Which identity provider the app signs in with. The MongoDB server names the issuer, and the
 * token goes to it in the clear unless it is `https`. So an `http` issuer is allowed only on this
 * computer, where nothing on the network can read the exchange: a test fixture or a local
 * provider.
 */

/** True for `localhost`, `127.0.0.0/8` and `::1`, with or without the IPv6 brackets. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** Why the app refuses to sign in with `issuer`, or null when it may. */
export function oidcIssuerProblem(issuer: string): string | null {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return `The server names an identity provider whose address is not a URL: ${issuer}.`;
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return null;
  return `The server names the identity provider ${issuer}, which does not use https. The app signs in only over https, or over http on this computer.`;
}

/**
 * Why the app refuses to open the sign-in page at `address`, or null when it may. The address
 * comes from the provider's own discovery document, and the renderer hands it to the system's
 * opener. So it must be a web page: `https`, or `http` on this computer. Any other scheme, such
 * as `file:` or an application's own, would make the opener start something that is no browser.
 */
export function authorizationUrlProblem(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return "The identity provider's sign-in address is not a URL.";
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return null;
  return `The identity provider's sign-in page (${url.protocol}//${url.host}) does not use https. The app opens a sign-in page only over https, or over http on this computer.`;
}

/** The provider's host, for the dialog's "Sign in at …" line. */
export function providerHostOf(issuer: string): string {
  try {
    return new URL(issuer).host;
  } catch {
    return issuer;
  }
}

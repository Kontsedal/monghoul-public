/**
 * The pure rules of the MONGODB-OIDC method in the connection modal: when a form signs in through
 * the browser, the Redirect URI rule, the machine sign-in the app does not offer, and whether a
 * server needs "Trust this server with my sign-in".
 *
 * The sidecar runs the sign-in (`@shared/oidcSignIn` names the contract). These functions only
 * read the form, so the controller, the profile input and the tests share one answer.
 */
import { oidcRedirectUriProblem } from '@shared/oidcSignIn';
import { type ConnectionFormSnapshot, parseMongoUri } from '../connectionModal.helpers';
import type { ConnectionFormErrors } from '../connectionModal.types';

/** The URI problem of a pasted OIDC string that names a machine sign-in. */
export const OIDC_MACHINE_SIGN_IN_TEXT =
  'This connection string asks for an OIDC machine sign-in (ENVIRONMENT), which Monghoul cannot do. Remove ENVIRONMENT from authMechanismProperties to sign in through your browser.';

/** What Individual Fields says when it reads such a string. */
export const OIDC_MACHINE_SIGN_IN_FORM_TEXT =
  'This connection string asks for an OIDC machine sign-in (ENVIRONMENT), which Monghoul cannot do. Individual Fields signs in through your browser instead.';

/** True when the string asks for MONGODB-OIDC with the browser sign-in. */
export function uriUsesOidcBrowserSignIn(uri: string): boolean {
  const parsed = parseMongoUri(uri);
  return parsed?.authMethod === 'oidc' && !parsed.oidcMachineSignIn;
}

/** True when the string asks for an OIDC machine sign-in (an `ENVIRONMENT` property). */
export function uriAsksForOidcMachineSignIn(uri: string): boolean {
  return parseMongoUri(uri)?.oidcMachineSignIn === true;
}

/**
 * True when the form signs in through the browser: the OIDC method in Individual Fields, or a
 * connection string that names MONGODB-OIDC. Only then do the three OIDC settings apply.
 */
export function usesOidcSignIn(form: ConnectionFormSnapshot): boolean {
  return form.connectionMode === 'form'
    ? form.authMethod === 'oidc'
    : uriUsesOidcBrowserSignIn(form.uri);
}

/** Why the Redirect URI field is wrong, or null. An empty field means the default address. */
export function redirectUriProblemOf(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : oidcRedirectUriProblem(trimmed);
}

/** The OIDC rules of a Test or a Save: the machine sign-in, and the Redirect URI. */
export function oidcFormProblems(
  form: ConnectionFormSnapshot
): Pick<ConnectionFormErrors, 'uri' | 'oidcRedirectUri'> {
  const problems: Pick<ConnectionFormErrors, 'uri' | 'oidcRedirectUri'> = {};
  if (form.connectionMode === 'uri' && uriAsksForOidcMachineSignIn(form.uri)) {
    problems.uri = OIDC_MACHINE_SIGN_IN_TEXT;
  }
  const redirect = usesOidcSignIn(form) ? redirectUriProblemOf(form.oidcRedirectUri) : null;
  if (redirect !== null) problems.oidcRedirectUri = redirect;
  return problems;
}

/**
 * The hosts the driver sends an OIDC token to without `ALLOWED_HOSTS`: MongoDB Atlas and this
 * computer. A host on a suffix matches a subdomain of it, as the driver's `*.mongodb.net` does.
 */
const TRUSTED_HOST_SUFFIXES = [
  '.mongodb.net',
  '.mongodb-qa.net',
  '.mongodb-dev.net',
  '.mongodbgov.net',
  '.mongo.com'
];
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** A seed list entry's host: `[::1]:27017` gives `::1`, `db.example.com:27017` the name. */
function hostOf(entry: string): string {
  const value = entry.trim().toLowerCase();
  if (value.startsWith('[')) return value.slice(1, value.indexOf(']'));
  return value.split(':')[0]!.replace(/\.$/, '');
}

/** True when the driver would refuse to send a token to this host unless the user trusts it. */
export function hostNeedsOidcTrust(entry: string): boolean {
  const host = hostOf(entry);
  if (host === '' || LOOPBACK_HOSTS.has(host)) return false;
  return !TRUSTED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * True when the form's server is plainly outside the driver's list and the user does not trust
 * it: the dialog says so under the checkbox, before a connect fails on it.
 */
export function serverNeedsOidcTrust(form: ConnectionFormSnapshot): boolean {
  if (form.oidcTrustServer || !usesOidcSignIn(form)) return false;
  if (form.connectionMode === 'form') return hostNeedsOidcTrust(form.host);
  const parsed = parseMongoUri(form.uri);
  if (!parsed) return false;
  return [parsed.host, ...parsed.additionalHosts].some(hostNeedsOidcTrust);
}

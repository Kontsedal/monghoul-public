/**
 * The one gate in front of the opener for a MONGODB-OIDC sign-in page. The URL arrives in an
 * event from the sidecar, and the sidecar checks it too, but a string from an event is not safe
 * for the system opener on its own: a `file:` or `javascript:` URL would run something local.
 */
import type { OpenerService } from '@renderer/platform/services/platform';

/** The loopback hosts an `http:` sign-in page may use; `URL` keeps the brackets of IPv6. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True for an `https:` URL, or an `http:` URL on this computer. */
export function isSafeAuthorizationUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Opens the sign-in page in the system browser. False when the URL is refused or the opener
 * failed, so the caller can say so.
 */
export async function openAuthorizationUrl(opener: OpenerService, url: string): Promise<boolean> {
  if (!isSafeAuthorizationUrl(url)) return false;
  try {
    await opener.openUrl(url);
    return true;
  } catch {
    return false;
  }
}

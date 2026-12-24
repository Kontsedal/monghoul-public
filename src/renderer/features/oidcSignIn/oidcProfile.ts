/**
 * Whether a saved profile signs in with MONGODB-OIDC: the OIDC method, or a connection string
 * that names MONGODB-OIDC with the browser sign-in. The tree's menu offers Sign Out for such a
 * profile only.
 */
import { uriUsesOidcBrowserSignIn } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.oidc';

export function profileUsesOidc(
  profile: { authMethod?: string | undefined; uri?: string | undefined } | undefined
): boolean {
  if (!profile) return false;
  return profile.authMethod === 'oidc' || uriUsesOidcBrowserSignIn(profile.uri ?? '');
}

/** What stops a Test or a Save of the form before it reaches the sidecar. */
import type { ConnectionFormSnapshot } from '../connectionModal.helpers';
import type { ConnectionFormErrors } from '../connectionModal.types';
import { oidcFormProblems } from './connectionModal.oidc';

/** The address: emptiness on the trimmed text, the URI's prefix on the raw one. */
function addressProblems(form: ConnectionFormSnapshot): Pick<ConnectionFormErrors, 'uri' | 'host'> {
  if (form.connectionMode === 'uri') {
    if (!form.uri.trim()) return { uri: 'Connection URI is required' };
    if (!form.uri.startsWith('mongodb://') && !form.uri.startsWith('mongodb+srv://')) {
      return { uri: 'URI must start with mongodb:// or mongodb+srv://' };
    }
    return {};
  }
  return form.host.trim() ? {} : { host: 'Host is required' };
}

/** Every problem of the form, for a Save. */
export function saveProblems(form: ConnectionFormSnapshot): ConnectionFormErrors {
  const problems: ConnectionFormErrors = addressProblems(form);
  // The OIDC rules: a machine sign-in the app cannot do, and the Redirect URI's.
  const oidc = oidcFormProblems(form);
  if (!problems.uri && oidc.uri) problems.uri = oidc.uri;
  if (oidc.oidcRedirectUri) problems.oidcRedirectUri = oidc.oidcRedirectUri;
  return problems;
}

/** The first problem of the form, for a Test: the address, then the OIDC rules. */
export function testProblems(form: ConnectionFormSnapshot): ConnectionFormErrors | null {
  const address = addressProblems(form);
  if (address.uri || address.host) return address;
  const oidc = oidcFormProblems(form);
  return oidc.uri || oidc.oidcRedirectUri ? oidc : null;
}

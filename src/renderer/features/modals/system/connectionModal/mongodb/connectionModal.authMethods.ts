/**
 * The connection modal's authentication method choice, and the question before a switch to a
 * connection string drops credentials.
 */
import type { Ctx, Signal } from '@kontsedal/olas-core';
import type { AuthMethod } from '@shared/connectionTypes';
import { OIDC_AUTH_LABEL } from '@shared/oidcSignIn';
import type { TestStatus } from '../connectionModal.types';

/**
 * Auth methods whose credentials a connection string cannot describe.
 *
 * SCRAM and username-password survive the switch — `buildUriFromForm` writes their mechanism
 * and embeds the username and password. These four do not: there is nowhere in a URI for a
 * certificate path and passphrase, an LDAP user, a Kerberos service and cache, or the AWS keys.
 * OIDC survives too: the string carries the mechanism and the hint, and URI mode shows the three
 * OIDC settings under the string.
 */
const AUTH_METHODS_A_URI_CANNOT_CARRY = new Set(['x509', 'ldap', 'kerberos', 'aws-iam']);

const AUTH_METHOD_LABELS: Record<string, string> = {
  x509: 'X.509 certificate',
  ldap: 'LDAP',
  kerberos: 'Kerberos',
  'aws-iam': 'AWS IAM',
  oidc: OIDC_AUTH_LABEL
};

export interface AuthMethodGateCollaborators {
  authMethod: Signal<AuthMethod>;
  testStatus: Signal<TestStatus>;
}

export function createAuthMethodGate(ctx: Ctx, collaborators: AuthMethodGateCollaborators) {
  const { authMethod, testStatus } = collaborators;

  /** Pick an authentication method. A pick clears the last connection test's result. */
  function selectAuthMethod(value: AuthMethod): void {
    authMethod.set(value);
    testStatus.set('idle');
  }

  /**
   * The question before "Individual Fields" → "Connection String" drops credentials the string
   * cannot describe, or `true` when there are none. See the controller's `switchToUriMode`.
   */
  function confirmUriSwitch(): Promise<boolean> | true {
    if (!AUTH_METHODS_A_URI_CANNOT_CARRY.has(authMethod.value)) return true;
    return ctx.deps.confirm.ask({
      title: 'Switch to a connection string?',
      message:
        `A connection string cannot describe ${AUTH_METHOD_LABELS[authMethod.value] ?? 'this'} ` +
        'authentication, so those credentials will be cleared when you save. You can switch ' +
        'back to Individual Fields before saving to keep them.',
      confirmLabel: 'Switch Anyway',
      variant: 'danger'
    });
  }

  return { selectAuthMethod, confirmUriSwitch };
}

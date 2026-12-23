/**
 * "Sign in" where a read failed with `OIDC_SIGN_IN_REQUIRED_TEXT` and no tree row is at hand,
 * such as the Cluster Monitor's error panel. A connect the person asks for may open the browser,
 * so it is the sign-in. The tree's own status line runs the menu's Connect instead.
 */

import { errorMessage } from '@renderer/data/mutations';
import type { AppDeps } from '@renderer/platform/deps';
import { signInToastKey } from './oidcSignIn.controller';

/** Connects, which signs in through the browser. False when the connect failed: a toast says why. */
export async function signInAgain(
  deps: Pick<AppDeps, 'trpc' | 'toast'>,
  connectionId: string
): Promise<boolean> {
  try {
    await deps.trpc.connectionTree.connect.mutate({ connectionId });
    return true;
  } catch (error) {
    deps.toast.error('Failed to connect', {
      detail: errorMessage(error, 'Unknown error'),
      key: signInToastKey(connectionId)
    });
    return false;
  }
}

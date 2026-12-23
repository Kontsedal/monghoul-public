/**
 * The connection menu's Sign Out, for a MONGODB-OIDC connection (`profileUsesOidc`). The sidecar
 * forgets the connection's tokens, stops a running sign-in and disconnects it, so the next
 * connect opens the browser again.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import type { ConnectionMenuTarget } from '../sidebar.types';

export function createOidcSignOut(ctx: Ctx, closeMenu: () => void) {
  return async function signOutOidc(target: ConnectionMenuTarget): Promise<void> {
    closeMenu();
    try {
      await ctx.deps.trpc.connectionTree.oidcSignOut.mutate({ connectionId: target.connectionId });
      ctx.deps.toast.success(
        `Signed out of "${target.connectionName}". Monghoul forgot the sign-in, so the next connect opens your browser.`
      );
    } catch (error) {
      ctx.deps.toast.error('Failed to sign out', { detail: errorMessage(error, 'Unknown error') });
    }
  };
}

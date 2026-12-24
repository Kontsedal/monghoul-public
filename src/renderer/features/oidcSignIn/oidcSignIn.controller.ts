/**
 * The app-wide MONGODB-OIDC sign-in handler, a root child of the main window. On
 * `oidcSignIn:started` it opens the provider's page in the system browser and shows a lasting toast
 * (connection, provider, Open the page again, Cancel); `oidcSignIn:ended` removes it, or a failure
 * replaces it with the sidecar's sentence.
 * - Only `appController` attaches it (with the stream, in `ensureServerPush`), so the page opens
 *   once however many windows hear the event.
 * - The URL is checked again here (`authorizationUrl.ts`) before the opener gets it.
 * - The connection dialog shows its own Test's sign-in (`oidcSignInShown`), so no toast covers it;
 *   the page still opens from here.
 * - The waiting toast, the failure and the tree's "Failed to connect" share one key per connection
 *   (`signInToastKey`), so a failure shows one toast.
 */
import { createQuery, defineController } from '@kontsedal/olas-core';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { OIDC_WAITING_TEXT, type OidcSignInStarted } from '@shared/oidcSignIn';
import { openAuthorizationUrl } from './authorizationUrl';

/** The toast key of a connection's sign-in: its wait, its failure, and the tree's connect. */
export function signInToastKey(connectionId: string): string {
  return `oidc-sign-in:${connectionId}`;
}

/** What the toast and the error say when the page did not open. */
export const PAGE_NOT_OPENED_TEXT = 'Monghoul could not open the sign-in page.';

export const oidcSignInController = defineController((ctx) => {
  const { events, toast, opener } = ctx.deps;
  /** The operations whose sign-in the connection dialog shows itself. */
  const shownByDialog = new Set<string>();
  /** The sign-ins with a waiting toast on screen, by sign-in ID. */
  const toasted = new Map<string, OidcSignInStarted>();

  /** The profiles' names, for the toast. The sidebar reads the same list, so this adds no read. */
  const profiles = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
  const connectionName = (connectionId: string): string =>
    profiles.data.peek()?.find((profile) => profile.id === connectionId)?.name ?? 'this connection';

  async function openPage(url: string): Promise<void> {
    if (!(await openAuthorizationUrl(opener, url))) toast.error(PAGE_NOT_OPENED_TEXT);
  }

  /** Stops the sign-in. The sidecar answers false when it ended already, which needs nothing. */
  async function cancel(signInId: string): Promise<void> {
    await ctx.deps.trpc.connectionTree.cancelOidcSignIn.mutate({ signInId });
  }

  function showWaiting(started: OidcSignInStarted): void {
    toasted.set(started.signInId, started);
    const name = connectionName(started.connectionId);
    toast.info(`${OIDC_WAITING_TEXT} Sign in to ${name} at ${started.providerHost}.`, 0, {
      key: signInToastKey(started.connectionId),
      action: {
        label: 'Open the page again',
        keepOpen: true,
        onClick: () => openPage(started.authorizationUrl)
      },
      secondaryAction: { label: 'Cancel', onClick: () => cancel(started.signInId) }
    });
  }

  ctx.on(events.oidcSignInShown, ({ operationId, shown }) => {
    if (shown) shownByDialog.add(operationId);
    else shownByDialog.delete(operationId);
  });

  ctx.on(events.oidcSignInStarted, (started) => {
    void openPage(started.authorizationUrl);
    if (started.operationId !== null && shownByDialog.has(started.operationId)) return;
    showWaiting(started);
  });

  ctx.on(events.oidcSignInEnded, (ended) => {
    if (!toasted.delete(ended.signInId)) return;
    const key = signInToastKey(ended.connectionId);
    // A sign-in that failed or ran out of time says why, in place of the wait. A done or a
    // cancelled one needs no word: the connection opens, or the person pressed Cancel.
    if ((ended.outcome === 'failed' || ended.outcome === 'timed-out') && ended.message) {
      toast.error(ended.message, { key });
      return;
    }
    toast.dismiss?.(key);
  });

  return {
    /** Marker, as `serverPushController.ready`: there is nothing to read here. */
    ready: true as const
  };
});

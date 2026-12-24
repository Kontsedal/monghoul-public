/**
 * The browser sign-in (MONGODB-OIDC) the connection modal's Test waits for. The sidecar names the
 * Test's operation in `oidcSignIn:started` and `oidcSignIn:ended` (an unsaved profile's
 * `connectionId` is `test:<operationId>`), so this matches on the operation alone. While waiting,
 * the footer names the provider's host and offers the page again; a sign-in that ends without a
 * token shows the sidecar's sentence. `oidcSignInShown` keeps the app-wide waiting toast off the
 * dialog; the main window still opens the browser.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { computed, signal } from '@kontsedal/olas-core';
import { openAuthorizationUrl } from '@renderer/features/oidcSignIn/authorizationUrl';
import type { OidcSignInStarted } from '@shared/oidcSignIn';

export function createSignInWait(ctx: Ctx, runningTestId: () => string | null) {
  const { events } = ctx.deps;
  /** The sign-in the running Test waits for, or null. */
  const waiting = signal<OidcSignInStarted | null>(null);
  /** The sentence of a sign-in that ended without a token in this attempt. */
  const endedMessage = signal<string | null>(null);
  /** A sign-in started in this attempt: a failed Test then shows its sentence in the footer. */
  let signedIn = false;

  ctx.on(events.oidcSignInStarted, (started) => {
    if (started.operationId === null || started.operationId !== runningTestId()) return;
    signedIn = true;
    endedMessage.set(null);
    waiting.set(started);
  });
  ctx.on(events.oidcSignInEnded, (ended) => {
    if (waiting.peek()?.signInId !== ended.signInId) return;
    waiting.set(null);
    endedMessage.set(ended.outcome === 'done' ? null : ended.message);
  });

  return {
    waiting,
    endedMessage,
    waitingAt: computed(() => waiting.value?.providerHost ?? null),

    /** A Test starts: the modal shows its sign-in, and the last attempt's sentence goes. */
    begin(operationId: string): void {
      signedIn = false;
      endedMessage.set(null);
      events.oidcSignInShown.emit({ operationId, shown: true });
    },

    /** The Test ended or was cancelled: its wait shows no more. A newer Test keeps its own. */
    end(operationId: string): void {
      if (waiting.peek()?.operationId === operationId) waiting.set(null);
      events.oidcSignInShown.emit({ operationId, shown: false });
    },

    /** A failed Test: the sign-in's sentence, else the Test's error when a sign-in started. */
    failed(error: unknown): void {
      if (!signedIn || endedMessage.peek() !== null) return;
      if (error instanceof Error && error.message) endedMessage.set(error.message);
    },

    /** Opens the same sign-in page again, for a person who closed the tab. */
    openPageAgain(): void {
      const started = waiting.peek();
      if (!started) return;
      void openAuthorizationUrl(ctx.deps.opener, started.authorizationUrl).then((opened) => {
        if (!opened) ctx.deps.toast.error('Monghoul could not open the sign-in page.');
      });
    }
  };
}

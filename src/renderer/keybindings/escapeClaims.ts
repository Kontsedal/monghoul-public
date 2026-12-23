/**
 * Who owns Escape: the innermost open surface. `app.closeDialog` runs from a capture-phase `window`
 * listener and sees every Escape first, so without claims an open suggestion list, tip, selected
 * log row or locked modal would lose Escape to an outer closer.
 *
 * A surface with something to dismiss claims Escape while it does. Claims form a stack, so the last
 * opened answers first; `app.closeDialog` hands the key to the stack and stops the event when a
 * claim takes it. A claim returns false to pass the key down. A surface keeps its own key handler
 * too, for when no dispatcher is mounted.
 *
 * A surface that closes from its own listener further in answers `'target'`: the command leaves the
 * event alone. An open Monaco widget does this (`editor/widgetEscapeClaim.ts`).
 *
 * Module state, not React context, because `Select` and `InfoTip` claim Escape where no keybinding
 * provider is above them. Each window has its own stack.
 */

/**
 * True when the claim took the key, and false to pass it to the claim below. `'target'` when the
 * element the key was pressed in takes it from its own listener.
 */
export type EscapeClaimAnswer = boolean | 'target';

export type EscapeClaim = (e: KeyboardEvent) => EscapeClaimAnswer;

interface ClaimEntry {
  claim: EscapeClaim;
}

const claims: ClaimEntry[] = [];

/** Push a claim on top of the stack. Returns the function that releases it. */
export function claimEscape(claim: EscapeClaim): () => void {
  const entry: ClaimEntry = { claim };
  claims.push(entry);
  return () => {
    const index = claims.indexOf(entry);
    if (index >= 0) claims.splice(index, 1);
  };
}

/**
 * Offer `e` to the claims, newest first. Returns the answer of the claim that took it, or false.
 *
 * The loop walks a copy, because a claim that closes its surface can release itself, or a claim
 * below it, while the loop runs.
 */
export function runEscapeClaims(e: KeyboardEvent): EscapeClaimAnswer {
  const snapshot = [...claims];
  for (let i = snapshot.length - 1; i >= 0; i--) {
    const answer = snapshot[i]!.claim(e);
    if (answer) return answer;
  }
  return false;
}

/** Test-only: drop every claim. */
export function __resetEscapeClaimsForTest(): void {
  claims.length = 0;
}

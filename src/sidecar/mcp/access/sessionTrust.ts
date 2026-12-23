/**
 * "Approve, and stop asking me about this one for now." Not `toolPolicy.toolOverrides`, the
 * persisted per-tool answer: approving the fourth copy in a row means "stop interrupting this
 * task", and storing it would quietly widen what an assistant may do unattended. So it lives in
 * memory per MCP session and dies with it; there is no way to make it durable.
 *
 * Keyed by session, not client: `clientInfo` is self-reported, while a session id is minted by the
 * transport. It does not bypass the access scope or blocked categories: `invokeTool` checks block,
 * scope, then policy, and this is consulted inside the policy step.
 */

/** sessionId → the tool names trusted for the rest of that session. */
const trustedBySession = new Map<string, Set<string>>();

/**
 * Remember that the user approved `toolName` for `sessionId` and does not want to be asked again.
 *
 * A call with no session id is a no-op rather than a global grant: `extra.sessionId` is absent for
 * a request the transport could not attribute, and "trusted for every session" is not a thing a
 * user can be offered here.
 */
export function trustToolForSession(sessionId: string | null | undefined, toolName: string): void {
  if (!sessionId) return;
  let trusted = trustedBySession.get(sessionId);
  if (!trusted) {
    trusted = new Set();
    trustedBySession.set(sessionId, trusted);
  }
  trusted.add(toolName);
}

export function isToolTrustedForSession(
  sessionId: string | null | undefined,
  toolName: string
): boolean {
  if (!sessionId) return false;
  return trustedBySession.get(sessionId)?.has(toolName) === true;
}

/**
 * Called by the transport when a session ends — an explicit close, or the idle sweep.
 *
 * This is the whole lifetime guarantee, so it has to run on EVERY path a session can leave by. A
 * missed one would leave a grant alive against a session id that can no longer be reached, which
 * is harmless in itself and would still grow the map without bound.
 */
export function forgetSessionTrust(sessionId: string): void {
  trustedBySession.delete(sessionId);
}

/** Drops the tools `affected` names from every session's grants. */
export function forgetToolTrust(affected: (toolName: string) => boolean): void {
  for (const [sessionId, trusted] of trustedBySession) {
    for (const toolName of trusted) if (affected(toolName)) trusted.delete(toolName);
    if (trusted.size === 0) trustedBySession.delete(sessionId);
  }
}

/** What the drawer shows, and what a test asserts on. */
export function trustedToolsForSession(sessionId: string): string[] {
  return [...(trustedBySession.get(sessionId) ?? [])];
}

/** Test-only: forget every grant a previous case left behind. */
export function __clearSessionTrustForTests(): void {
  trustedBySession.clear();
}

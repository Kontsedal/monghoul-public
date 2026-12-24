/**
 * The warning a favourite or snippet gets when saved with a credential in its text.
 * `shared/query/queryRedaction.ts` redacts the operation log but leaves these alone, because a stored
 * query that comes back as `[redacted]` is broken; the text is stored as written. A message, not a
 * toast, so each caller uses its own seam (`data/writes/favorites.ts`'s `toastService`, the
 * snippets modal's `ctx.deps.toast`).
 */
import { containsCredential } from '@shared/query/queryRedaction';

export type SavedQueryKind = 'favorite' | 'snippet';

/**
 * The wording, in one place.
 *
 * Two call sites answer the question differently — an add reads the `code` the sidecar handed
 * back, a sync reads a flag the sidecar computed — so the TEXT has to live apart from the check
 * or the two copies drift.
 */
export function savedCredentialMessage(kind: SavedQueryKind): string {
  return `This ${kind} contains what looks like a credential. It is saved exactly as you wrote it, because Monghoul does not edit a query you chose to keep.`;
}

/** The notice for this text, or `null` when there is nothing to say. */
export function savedCredentialNotice(
  kind: SavedQueryKind,
  code: string | undefined
): string | null {
  return containsCredential(code) ? savedCredentialMessage(kind) : null;
}

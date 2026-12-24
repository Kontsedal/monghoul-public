/**
 * The stack of peeked documents: each entry's read and its answer. An answer lands only while its
 * own peek is still open.
 */
import { type Ctx, computed, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { peekJsonTree } from '@renderer/features/sqlQuery/json/providerJson';
import { endColumns, type RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { ReferenceSource } from './referenceHints';

/** The link's box; `beside` makes a deeper peek open next to its parent. */
export type PeekAnchor = {
  left: number;
  top: number;
  bottom: number;
  beside?: { left: number; right: number; top: number };
};

export type ReferencePeek = {
  hint: RelationshipHint;
  value: unknown;
  anchor: PeekAnchor;
  /** Which read this entry is waiting for, so a late answer cannot land in a newer peek. */
  token: number;
} & (
  | { status: 'loading' }
  | {
      status: 'found';
      document: Record<string, unknown>;
      /** A SQL row with JSON columns read as nested values; Copy uses `document`. */
      tree?: Record<string, unknown>;
      ms: number;
      /** The fields the peek cut, which no deeper peek takes as a key. */
      cut?: readonly string[];
    }
  | { status: 'missing'; ms: number }
  | { status: 'error'; message: string }
);

export function createReferencePeeks(
  ctx: Ctx,
  { connectionId: connection, dbName: database, sql }: ReferenceSource
) {
  /** The open peeks, the first one opened from the result and each next one from the one below. */
  const peeks = signal<readonly ReferencePeek[]>([]);
  /** The top peek, the one the keyboard and a plain call act on. */
  const peek = computed<ReferencePeek | null>(() => peeks.value.at(-1) ?? null);
  /**
   * The last read's token. Each read gets a new one and its peek holds it, so an answer lands
   * only while its own peek is still open: a closed or replaced peek drops it.
   */
  let sequence = 0;
  const top = () => peeks.peek().length - 1;
  const at = (level: number) => peeks.peek()[level];
  /** Replace the peek at `level` with `next`, dropping every peek above it. */
  const setAt = (level: number, next: ReferencePeek) => {
    peeks.set([...peeks.peek().slice(0, level), next]);
  };
  /** Close the peek at `level` and every peek above it. */
  const closeFrom = (level: number) => {
    peeks.set(peeks.peek().slice(0, Math.max(0, level)));
  };

  async function show(level: number, hint: RelationshipHint, value: unknown, anchor: PeekAnchor) {
    const connectionId = connection.peek();
    const dbName = database.peek();
    if (!connectionId || !dbName) return;
    const mine = ++sequence;
    setAt(level, { hint, value, anchor, token: mine, status: 'loading' });
    // An answer lands only where it was asked for, and only if nothing replaced that peek since.
    const land = (next: ReferencePeek) => {
      if (at(level)?.token === mine) setAt(level, next);
    };
    try {
      const answer = await ctx.deps.trpc.databaseMap.followReference.query({
        connectionId,
        dbName,
        collection: hint.target.collection,
        path: hint.target.path,
        ...(sql ? { columns: endColumns(hint.target) } : {}),
        value
      });
      const tree =
        answer.document && answer.json ? peekJsonTree(answer.document, answer.json) : null;
      land(
        answer.document
          ? {
              hint,
              value,
              anchor,
              token: mine,
              status: 'found',
              document: answer.document,
              ...(tree ? { tree } : {}),
              ms: answer.ms,
              ...(answer.cut ? { cut: answer.cut } : {})
            }
          : { hint, value, anchor, token: mine, status: 'missing', ms: answer.ms }
      );
    } catch (error) {
      land({
        hint,
        value,
        anchor,
        token: mine,
        status: 'error',
        message: errorMessage(error, 'The document could not be read')
      });
    }
  }

  return { peeks, peek, top, at, closeFrom, show };
}

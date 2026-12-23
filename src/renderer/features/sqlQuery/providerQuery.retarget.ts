/**
 * Moves a draft to another connection, database or schema. A review holds the target, and pending
 * grid edits ask first.
 */
import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { databaseNamesOf } from './providerQuery.target';

export function createDraftRetarget(
  ctx: Ctx,
  {
    tabId,
    record,
    request: local,
    change,
    connectionId,
    movedTo,
    revisionOf,
    underReview
  }: {
    tabId: string;
    record: ReadSignal<ProviderQueryTab | undefined>;
    /** The request the user edits. */
    request: ReadSignal<SqlRequest | null>;
    /** Saves a changed request. */
    change: (next: SqlRequest) => void;
    connectionId: ReadSignal<string | undefined>;
    /** A move this window sent and the record does not show yet. */
    movedTo: Signal<string | undefined>;
    /** A connection's revision; undefined when it is not in the list. */
    revisionOf: (connectionId: string) => number | undefined;
    underReview: ReadSignal<boolean>;
  }
) {
  const lanes = ctx.deps.commands.saveLanes();

  /** Retarget now, or after the user discards pending grid edits. */
  function retarget(work: () => void): void {
    const pending = ctx.deps.commands.pendingEdits();
    if (!pending.has(tabId)) {
      work();
      return;
    }
    void pending
      .guard(
        tabId,
        {
          confirm: (options) => ctx.deps.confirm.ask(options),
          toastError: (message, detail) => ctx.deps.toast.error(message, { detail })
        },
        'Changing the target'
      )
      .then((ok) => {
        if (ok) work();
      });
  }

  /**
   * Keep the database if the new connection has it, else its first one; an unreadable list keeps
   * it.
   */
  async function keepDatabaseOn(id: string, database: string): Promise<void> {
    const revision = revisionOf(id);
    if (revision === undefined) return;
    const listed = await databaseNamesOf(ctx.deps.trpc, record.peek()?.providerId, id, revision);
    const current = local.peek();
    // The user moved on, or chose a database meanwhile: theirs stands.
    if (!current || connectionId.peek() !== id || current.database !== database) return;
    if (!listed.complete || listed.names.length === 0 || listed.names.includes(database)) return;
    change({ ...current, database: listed.names[0]!, schema: null });
  }

  return {
    /** A new database: its schema goes back to the search path. */
    setDatabase(database: string): void {
      const current = local.peek();
      // The review's target stays, as the toolbar's locked selectors say.
      if (!current || underReview.peek() || current.database === database) return;
      retarget(() => change({ ...current, database, schema: null }));
    },
    /** Database and schema stay; the save clears the result and stops the run. */
    setConnection(id: string): void {
      const current = local.peek();
      if (!current || underReview.peek() || id === connectionId.peek()) return;
      retarget(() => {
        // The lane holds the move first, so the draft's effect does not end it at once.
        lanes.submitRequest(tabId, current, id);
        movedTo.set(id);
        void keepDatabaseOn(id, current.database);
      });
    },
    /** A schema, or `null` for `Default search path`. */
    setSchema(schema: string | null): void {
      const current = local.peek();
      if (!current || underReview.peek() || current.schema === schema) return;
      retarget(() => change({ ...current, schema }));
    }
  };
}

/**
 * The result menus' actions with work of their own: the filter and query sort rows, Open Table and
 * Show Diff.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { openProviderDraft } from '@renderer/workspace/providers/openProviderDraft';
import { tabularOf } from '@shared/providers/sql/sqlResult';
import type { FilterAction } from './providerQuery.filter';
import type { ResultMenusInputs, ResultTarget } from './providerResult.target';
import { diffKeys, sqlRowDiffEntries } from './providerRowDiff';

export function createResultCommands(ctx: Ctx, inputs: ResultMenusInputs) {
  const { grid, mutation } = inputs;
  /** A filter or query sort row's state: the change it would make, or why there is none. */
  const filterAvailability = (action: FilterAction) => (t: ResultTarget) =>
    inputs.filter && t.columnId !== undefined
      ? inputs.filter.availability(
          {
            operationId: t.operationId,
            columnId: t.columnId,
            ...(t.rowIndex === undefined ? {} : { rowIndex: t.rowIndex })
          },
          action
        )
      : { ok: false as const, reason: 'This result cannot be filtered.' };
  const runFilter = (t: ResultTarget, action: FilterAction) => {
    if (t.columnId === undefined) return;
    inputs.filter?.apply(
      {
        operationId: t.operationId,
        columnId: t.columnId,
        ...(t.rowIndex === undefined ? {} : { rowIndex: t.rowIndex })
      },
      action
    );
  };

  /**
   * Open table: the sidecar names the relation of the result's operation, and
   * its Browse draft opens with no run. A refusal is a toast.
   */
  async function openTable(operationId: string): Promise<void> {
    const connectionId = inputs.connectionId.peek();
    if (!connectionId) return;
    try {
      const relation = await ctx.deps.trpc.providerTabs.sourceRelation.query({
        tabId: inputs.tabId,
        operationId
      });
      await openProviderDraft(ctx.deps, connectionId, relation);
    } catch (error) {
      ctx.deps.toast.error('Could not open the table', {
        detail: error instanceof Error ? error.message : String(error)
      });
    }
  }

  /**
   * MongoDB's Document Diff window on the selected rows, in their shown order. Its label
   * is the table's first key column when the result has edit facts, else the row number.
   */
  function showDiff(): void {
    const part = grid.selectionPart();
    const result = inputs.result.peek();
    const payload = result ? tabularOf(result) : null;
    if (!part || part.rows.length < 2 || !payload) return;
    const columns = payload.columns;
    const { entries, labelFields } = sqlRowDiffEntries(columns, payload.rows, part.rows);
    const facts = mutation?.facts.peek();
    const keyId = facts?.editable
      ? facts.columns.find((column) => column.refusal === 'key')?.columnId
      : undefined;
    // The keys are in the columns' order, as the entries' fields are.
    const ordered = [...columns].sort((a, b) => a.ordinal - b.ordinal);
    const keyAt = keyId === undefined ? -1 : ordered.findIndex((c) => c.id === keyId);
    ctx.deps.modals.openRegistry('document-diff', {
      rows: entries,
      labelFields,
      defaultLabel: keyAt < 0 ? '__row__' : (diffKeys(ordered)[keyAt] ?? '__row__')
    });
  }

  return { filterAvailability, runFilter, openTable, showDiff };
}

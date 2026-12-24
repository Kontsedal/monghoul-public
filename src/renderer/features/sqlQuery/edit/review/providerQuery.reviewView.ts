/** The review dialog's view of a prepared batch: each change with its row as the read showed it. */
import type { ReadSignal } from '@kontsedal/olas-core';
import type {
  MutationReviewPreview,
  MutationReviewView
} from '@renderer/platform/services/mutationReview';
import { sqlGridEditsOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import type {
  PgEditValue,
  PgPreparedMutation,
  PgPreviewChange
} from '@shared/providers/postgresql/postgresqlEdit';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { isCutCell } from '@shared/providers/tabular';
import { cellText } from '../../grid/providerGrid';
import type { ProviderMutation } from '../providerQuery.mutation';

/** ClickHouse lists `changes` per stage; a PostgreSQL statement is one change. */
export const changesOf = (prepared: PgPreparedMutation): PgPreviewChange[] =>
  prepared.changes ?? prepared.statements;

export function createReviewView(inputs: {
  mutation: Pick<ProviderMutation, 'facts' | 'keyTextOf'>;
  result: ReadSignal<SqlResult | null>;
}) {
  const { mutation } = inputs;

  /** The read cell of a row token and a column name, for the review's Before; null when cut. */
  function beforeOf(rowToken: string, column: string): PgEditValue | null {
    const facts = mutation.facts.peek();
    const table = tabularOf(inputs.result.peek());
    if (!facts?.editable || !table) return null;
    const row = facts.rowTokens.indexOf(rowToken);
    const columnId = facts.columns.find((c) => c.name === column)?.columnId;
    const index = table.columns.findIndex((c) => c.id === columnId);
    const cell = row < 0 || index < 0 ? undefined : table.rows[row]?.[index];
    if (cell === null) return { kind: 'null' };
    return typeof cell === 'string' ? { kind: 'value', text: cell } : null;
  }

  /** The grid's text for a cut or bytes cell, so the review shows what the user saw. */
  function previewOf(rowToken: string, column: string): MutationReviewPreview | undefined {
    const facts = mutation.facts.peek();
    const table = tabularOf(inputs.result.peek());
    if (!facts?.editable || !table) return undefined;
    const row = facts.rowTokens.indexOf(rowToken);
    const columnId = facts.columns.find((c) => c.name === column)?.columnId;
    const index = table.columns.findIndex((c) => c.id === columnId);
    const cell = row < 0 || index < 0 ? undefined : table.rows[row]?.[index];
    if (cell === undefined || cell === null || typeof cell === 'string') return undefined;
    const text = cellText(cell);
    return text === null ? undefined : { text, cut: isCutCell(cell) };
  }

  /** A change's row as the review and the outcome name it: its key text, or `New row`. */
  const targetOf = (target: PgPreviewChange['target']) =>
    'rowToken' in target ? mutation.keyTextOf(target.rowToken) : 'New row';

  function viewOf(prepared: PgPreparedMutation): MutationReviewView {
    const providerId = inputs.result.peek()?.providerId ?? 'postgresql';
    const facts = mutation.facts.peek();
    const types = new Map<string, string>(
      facts?.editable
        ? [
            ...facts.insert.fields.map((f) => [f.name, f.type] as const),
            ...facts.columns.map((c) => [c.name, c.type] as const)
          ]
        : []
    );
    // The JSON columns by name: their review offers the Document Diff window.
    const table = tabularOf(inputs.result.peek());
    const jsonNames = new Set(
      (facts?.editable ? facts.columns : [])
        .filter((c) => table?.columns.find((t) => t.id === c.columnId)?.category === 'json')
        .map((c) => c.name)
    );
    return {
      relation: `${prepared.relation.schema}.${prepared.relation.name}`,
      // The grid's column order, then an insert's field the read did not show.
      ...(facts?.editable
        ? {
            columns: [
              ...facts.columns.map((c) => ({ name: c.name, type: c.type })),
              ...facts.insert.fields
                .filter((f) => !facts.columns.some((c) => c.name === f.name))
                .map((f) => ({ name: f.name, type: f.type }))
            ]
          }
        : {}),
      database: prepared.database,
      connectionName: prepared.connectionName,
      counts: prepared.counts,
      expiresAt: prepared.expiresAt,
      changes: changesOf(prepared).map((change) => {
        const token = 'rowToken' in change.target ? change.target.rowToken : null;
        return {
          changeIndex: change.changeIndex,
          kind: change.kind,
          target: targetOf(change.target),
          cells: change.cells.map((cell) => ({
            column: cell.column,
            type: types.get(cell.column) ?? '',
            before: token === null ? null : beforeOf(token, cell.column),
            after: cell.value,
            ...(jsonNames.has(cell.column) ? { json: true as const } : {}),
            ...(() => {
              const preview = token === null ? undefined : previewOf(token, cell.column);
              return preview ? { beforePreview: preview } : {};
            })()
          })),
          // A delete names what it removes: its row as the loaded result shows it.
          ...(change.kind === 'delete' && token !== null && facts?.editable
            ? {
                values: facts.columns.map((c) => {
                  const preview = previewOf(token, c.name);
                  return {
                    column: c.name,
                    type: c.type,
                    value: beforeOf(token, c.name),
                    ...(preview ? { preview } : {})
                  };
                })
              }
            : {})
        };
      }),
      statements: prepared.statements.map((statement) => ({
        kind: statement.kind,
        sql: statement.sql,
        parameters: statement.parameters,
        changeCount: statement.changeIndexes?.length ?? 1
      })),
      providerId,
      transaction: sqlGridEditsOf(providerId).transaction,
      ...(prepared.largeTable ? { largeTable: true as const } : {}),
      // The row policies could not be read, so the review warns of hidden rows.
      ...(prepared.rowPolicyUnread ? { rowPolicyUnread: true as const } : {})
    };
  }

  return { viewOf, targetOf };
}

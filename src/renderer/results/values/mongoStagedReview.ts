/**
 * The review and outcome of a MongoDB result's staged edits, as plain data (the draft is
 * `mongoEditDraft.ts`, the script `stagedApplyCodegen.ts`); `resultViewer.stagedApply.ts` builds
 * every engine's dialog and outcome list from it. Changes are listed in apply order
 * (`orderedChanges`: deletes, then updates), each targeted by its `_id` as the delete confirm
 * writes it (`formatIdForDisplay`). An update shows each path with the new value's BSON type, the
 * read value as a shell literal (or `absent`) and the new value as written; a delete shows the read
 * top-level fields less `_id`. Each change is one statement; there is no transaction.
 */

import type { ChangeOutcomeLine } from '@renderer/features/sqlQuery/edit/providerQuery.review';
import type {
  MutationReviewChange,
  MutationReviewValue,
  MutationReviewView
} from '@renderer/platform/services/mutationReview';
import { serializeTypedValue, serializeValue } from './documentCodegen';
import { TYPE_LABELS } from './documentEdit';
import { formatIdForDisplay } from './idDisplay';
import type { MongoDraftChange, MongoEditDraft, ReadValue } from './mongoEditDraft';
import { orderedChanges } from './mongoEditDraft';
import { type ChangeOutcome, changeStatement } from './stagedApplyCodegen';

/** A field as read, as the review shows it: a shell literal with its exact type, or absent. */
export function readValueText(read: ReadValue): MutationReviewValue {
  if (read.kind === 'absent') return { kind: 'absent' };
  const { value, mark } = read;
  if (mark?.type === 'undefined') return { kind: 'value', text: 'undefined' };
  // The mark keeps a Long's digits and a whole-number Double's type, as Copy Value does.
  return { kind: 'value', text: serializeValue(value, 2, mark ? () => mark : undefined, ['v']) };
}

/** The review's line of one change. */
function reviewChange(change: MongoDraftChange, changeIndex: number): MutationReviewChange {
  const target = formatIdForDisplay(change.documentId);
  if (change.kind === 'delete') {
    return {
      changeIndex,
      kind: 'delete',
      target,
      cells: [],
      values: Object.entries(change.document)
        .filter(([key]) => key !== '_id')
        .map(([key, value]) => ({
          column: key,
          type: '',
          value: { kind: 'value', text: serializeValue(value) }
        }))
    };
  }
  return {
    changeIndex,
    kind: 'update',
    target,
    cells: change.fields.map((field) => ({
      column: field.path,
      type: TYPE_LABELS[field.after.type],
      before: readValueText(field.before),
      after: { kind: 'value', text: serializeTypedValue(field.after.value, field.after.type) }
    }))
  };
}

/**
 * The table's columns: each updated path first, in staged order, then the fields of a deleted
 * document. A deleted document has many fields, and the paths of the updates would else sit past
 * them, out of sight, so an update's row read as empty.
 */
function columnsOf(lines: readonly MutationReviewChange[]): { name: string; type: string }[] {
  const columns = new Map<string, string>();
  for (const line of lines) for (const cell of line.cells) columns.set(cell.column, cell.type);
  for (const line of lines) {
    for (const value of line.values ?? []) {
      if (!columns.has(value.column)) columns.set(value.column, value.type);
    }
  }
  return [...columns].map(([name, type]) => ({ name, type }));
}

/** The review dialog's view of a draft: one line per change, one statement per change. */
export function stagedReviewView(
  draft: MongoEditDraft,
  connectionName: string
): MutationReviewView {
  const changes = orderedChanges(draft);
  const { collection, dbName } = draft.source;
  const lines = changes.map(reviewChange);
  return {
    relation: collection,
    columns: columnsOf(lines),
    database: dbName,
    connectionName,
    counts: { updates: draft.updates.size, deletes: draft.deletes.size, inserts: 0 },
    changes: lines,
    statements: changes.map((change) => ({
      kind: change.kind,
      sql: changeStatement(collection, change),
      parameters: [],
      changeCount: 1
    })),
    providerId: 'mongodb',
    transaction: false
  };
}

/** Each change's status as the outcome list shows it, in apply order. */
export function outcomeLines(
  changes: readonly MongoDraftChange[],
  outcomes: readonly ChangeOutcome[]
): ChangeOutcomeLine[] {
  return changes.map((change, changeIndex) => {
    const outcome = outcomes[changeIndex] ?? { status: 'unknown', reason: '' };
    return {
      changeIndex,
      kind: change.kind,
      status:
        outcome.status === 'applied'
          ? 'applied'
          : outcome.status === 'notApplied'
            ? 'not-applied'
            : 'unknown',
      detail: outcome.status === 'applied' ? null : outcome.reason || null,
      target: formatIdForDisplay(change.documentId)
    };
  });
}

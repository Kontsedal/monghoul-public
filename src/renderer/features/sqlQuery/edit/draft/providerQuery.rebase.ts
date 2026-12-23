/** Reload rows: the grid draft moved from the read it was staged on to a new read of its table. */
import type { PgEditValue, PgResultEdit } from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlCell } from '@shared/providers/sql/sqlResult';
import { type EditableResult, type GridDraft, rowRefusalOf } from '../providerMutationDraft';
import type { ShownRows } from './providerQuery.shownRows';

/** The read, facts and revision staged against, and each touched row's key text for Copy draft. */
export interface DraftBase {
  operationId: string;
  edit: EditableResult;
  revision: number | undefined;
  /** The database of the read: a write there makes the draft stale. */
  database: string | undefined;
  /** The connection of the read: Reload rows moves the draft only within it. */
  connectionId: string | undefined;
  keys: ReadonlyMap<string, string>;
  /** The key cells of each row it touches, in the key's column order: Reload rows finds the row. */
  keyCells: ReadonlyMap<string, readonly (SqlCell | undefined)[]>;
  /** The engine of the read: Copy draft writes its names and literals. */
  providerId: string | undefined;
}

/** A moved draft, its rows' keys in the new read, and what the new read cannot take. */
export interface RebasedDraft {
  edit: EditableResult;
  draft: GridDraft;
  keys: Map<string, string>;
  keyCells: Map<string, (SqlCell | undefined)[]>;
  dropped: string[];
}

/**
 * Rebase onto a new read by key values and names; what cannot be placed drops out and is named.
 * Null when the new read is not of the same table with the same key.
 */
export function rebaseDraft(
  old: GridDraft,
  staged: DraftBase,
  now: PgResultEdit,
  /** Where the draft runs now. */
  place: { connectionId: string | undefined; database: string | undefined },
  { readCell, keyOf, keyCellsOf }: ShownRows
): RebasedDraft | null {
  // The same table of the same database on the same connection.
  const sameTable =
    now.editable &&
    place.connectionId === staged.connectionId &&
    place.database === staged.database &&
    now.relation.schema === staged.edit.relation.schema &&
    now.relation.name === staged.edit.relation.name;
  const keyNames = (e: EditableResult) =>
    e.columns.filter((c) => c.refusal === 'key').map((c) => c.name);
  if (
    !now.editable ||
    !sameTable ||
    keyNames(now).join('\0') !== keyNames(staged.edit).join('\0')
  ) {
    return null;
  }
  // A key two rows of the new read share, and a row the new read refuses, take no change: the
  // change drops out and is named.
  const tokenByKey = new Map<string, string>();
  const shared = new Set<string>();
  for (const token of now.rowTokens) {
    const key = JSON.stringify(keyCellsOf(now, token));
    if (tokenByKey.has(key)) shared.add(key);
    tokenByKey.set(key, token);
  }
  for (const key of shared) tokenByKey.delete(key);
  for (const [key, token] of tokenByKey) {
    if (rowRefusalOf(now, token) !== null) tokenByKey.delete(key);
  }
  // A column and an insert field move by name and attribute number: a column made again under
  // the same name is another attribute.
  const at = (name: string, attnum: number) => `${name}#${attnum}`;
  const oldColumns = new Map(staged.edit.columns.map((c) => [c.columnId, c]));
  const newColumns = new Map(now.columns.map((c) => [at(c.name, c.attnum), c]));
  const oldFields = new Map(staged.edit.insert.fields.map((f) => [f.fieldId, f]));
  const newFields = new Map(now.insert.fields.map((f) => [at(f.name, f.attnum), f.fieldId]));
  const canInsert = now.insert.refusal === null;
  const dropped: string[] = [];
  const tokenOf = (token: string) => {
    const next = tokenByKey.get(JSON.stringify(staged.keyCells.get(token) ?? []));
    if (next === undefined) dropped.push(staged.keys.get(token) ?? 'a loaded row');
    return next;
  };
  const updates = new Map<string, Map<string, PgEditValue>>();
  for (const [token, cells] of old.updates) {
    const next = tokenOf(token);
    if (next === undefined) continue;
    const moved = new Map<string, PgEditValue>();
    for (const [columnId, value] of cells) {
      const was = oldColumns.get(columnId);
      const column = was ? newColumns.get(at(was.name, was.attnum)) : undefined;
      if (!column || column.refusal !== null) {
        // The column is gone, or the login may not change it now: name the change.
        dropped.push(`${staged.keys.get(token) ?? 'a loaded row'} (${was?.name ?? columnId})`);
        continue;
      }
      // The new row already holds this value: there is nothing to change.
      const read = readCell(now, next, column.columnId);
      if (value.kind === 'null' ? read === null : value.kind === 'value' && read === value.text) {
        continue;
      }
      moved.set(column.columnId, value);
    }
    if (moved.size > 0) updates.set(next, moved);
  }
  const deletes = new Set<string>();
  for (const token of old.deletes) {
    const next = tokenOf(token);
    if (next !== undefined) deletes.add(next);
  }
  const inserts = new Map<string, Map<string, PgEditValue>>();
  for (const [draftId, cells] of old.inserts) {
    const moved = new Map<string, PgEditValue>();
    let whole = canInsert;
    for (const [fieldId, value] of cells) {
      const was = oldFields.get(fieldId);
      const next = was ? newFields.get(at(was.name, was.attnum)) : undefined;
      if (next === undefined) whole = false;
      else moved.set(next, value);
    }
    // A new row that lost a value would insert another row: it drops out whole.
    if (whole) inserts.set(draftId, moved);
    else dropped.push('a new row');
  }
  const next: GridDraft = { ...old, updates, deletes, inserts };
  const keys = new Map<string, string>();
  const keyCells = new Map<string, (SqlCell | undefined)[]>();
  for (const token of [...updates.keys(), ...deletes]) {
    keys.set(token, keyOf(now, token));
    keyCells.set(token, keyCellsOf(now, token));
  }
  return { edit: now, draft: next, keys, keyCells, dropped };
}

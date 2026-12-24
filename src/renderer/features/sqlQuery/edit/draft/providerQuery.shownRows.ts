/** The rows of the shown read as the grid draft reads them: cells by token, and rows by key. */
import type { ReadSignal } from '@kontsedal/olas-core';
import type { PgEditValue, PgResultEdit } from '@shared/providers/postgresql/postgresqlEdit';
import { type SqlCell, type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { type EditableResult, rowRefusalOf, sqlLiteral, sqlName } from '../providerMutationDraft';

export function createShownRows(
  result: ReadSignal<SqlResult | null>,
  facts: ReadSignal<PgResultEdit | null>
) {
  /** A loaded cell as the read shows it, by row token and column ID. */
  function readCell(edit: EditableResult, rowToken: string, columnId: string) {
    const table = tabularOf(result.peek());
    const row = edit.rowTokens.indexOf(rowToken);
    const column = table?.columns.findIndex((c) => c.id === columnId) ?? -1;
    if (!table || row < 0 || column < 0) return undefined;
    return table.rows[row]?.[column];
  }

  /** The key values of a loaded row as text, for Copy draft: never its token. */
  function keyOf(edit: EditableResult, rowToken: string): string {
    const keys = edit.columns.filter((c) => c.refusal === 'key');
    const providerId = result.peek()?.providerId;
    const parts = keys.map((c) => {
      const cell = readCell(edit, rowToken, c.columnId);
      const value = typeof cell === 'string' ? sqlLiteral(cell, c.type, providerId) : 'NULL';
      return `${sqlName(c.name, providerId)} = ${value}`;
    });
    return parts.length > 0 ? parts.join(', ') : 'a loaded row';
  }

  /** The key cells of a loaded row, in the key's column order. */
  function keyCellsOf(edit: EditableResult, rowToken: string): (SqlCell | undefined)[] {
    return edit.columns
      .filter((c) => c.refusal === 'key')
      .map((c) => readCell(edit, rowToken, c.columnId));
  }

  return {
    readCell,
    keyOf,
    keyCellsOf,
    /** The shown rows, as the edits ask for them. */
    lookups: {
      /** A cell of the shown read as a value, when it is whole (not cut, not bytes); else null. */
      readValueOf(rowToken: string, columnId: string): PgEditValue | null {
        const now = facts.peek();
        if (!now?.editable) return null;
        const cell = readCell(now, rowToken, columnId);
        if (cell === null) return { kind: 'null' };
        return typeof cell === 'string' ? { kind: 'value', text: cell } : null;
      },
      /** The key cells of a shown row, which find it again in a new read; null for none. */
      keyOfToken(rowToken: string): (SqlCell | undefined)[] | null {
        const now = facts.peek();
        return now?.editable && now.rowTokens.includes(rowToken) ? keyCellsOf(now, rowToken) : null;
      },
      /** The row whose key is `key`; null for none, two, or a refused row. */
      tokenOfKey(key: readonly (SqlCell | undefined)[]): string | null {
        const now = facts.peek();
        if (!now?.editable) return null;
        const wanted = JSON.stringify(key);
        const found = now.rowTokens.filter((t) => JSON.stringify(keyCellsOf(now, t)) === wanted);
        const token = found.length === 1 ? found[0]! : null;
        return token !== null && rowRefusalOf(now, token) === null ? token : null;
      },
      /** The name of a column of the shown read's facts, or null. */
      columnNameOf(columnId: string): string | null {
        const now = facts.peek();
        return (now?.editable && now.columns.find((c) => c.columnId === columnId)?.name) || null;
      },
      /** The editable column of the shown read with this name, or null. */
      columnIdOf(name: string): string | null {
        const now = facts.peek();
        if (!now?.editable) return null;
        return now.columns.find((c) => c.name === name && c.refusal === null)?.columnId ?? null;
      }
    }
  };
}

export type ShownRows = Omit<ReturnType<typeof createShownRows>, 'lookups'>;

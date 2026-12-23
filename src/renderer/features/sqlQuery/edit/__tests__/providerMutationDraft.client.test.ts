import {
  addRow,
  CUT_VALUE_TEXT,
  changesOf,
  deleteRows,
  draftText,
  type EditableResult,
  EMPTY_DRAFT,
  type GridDraft,
  pendingCount,
  removeNewRow,
  revertCell,
  type Staged,
  setCell,
  setNewValue,
  sqlLiteral,
  sqlName,
  undoDelete
} from '@renderer/features/sqlQuery/edit/providerMutationDraft';
import { PG_MUTATION_LIMITS } from '@shared/providers/postgresql/postgresqlEdit';
import { describe, expect, it } from 'vitest';

/**
 * The grid draft's rules: changes by row token or draft ID, the collapse rules, the refusals, the
 * limits, and the text Copy draft writes.
 */

const EDIT: EditableResult = {
  editable: true,
  snapshotId: 'snap',
  relation: { schema: 'sales', name: 'orders' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null },
    { columnId: 'c2', name: 'total', attnum: 3, type: 'numeric(12,2)', refusal: null }
  ],
  rowTokens: ['t0', 't1', 't2'],
  insert: {
    fields: [
      {
        fieldId: 'a1',
        name: 'id',
        attnum: 1,
        type: 'integer',
        required: true,
        hasDefault: false,
        columnId: 'c0'
      },
      {
        fieldId: 'a2',
        name: 'note',
        attnum: 2,
        type: 'text',
        required: false,
        hasDefault: false,
        columnId: 'c1'
      }
    ],
    refusal: null
  },
  canDelete: true
};

const value = (text: string) => ({ kind: 'value' as const, text });

function staged(answer: Staged): GridDraft {
  if (!answer.ok) throw new Error(answer.reason);
  return answer.draft;
}

const cell = (draft: GridDraft, rowToken: string, columnId: string, text: string, read = 'old') =>
  setCell(draft, EDIT, { rowToken, columnId, read }, value(text));

describe('the grid draft', () => {
  it('a cell set again replaces its value, and set back to the read is no change', () => {
    let draft = staged(cell(EMPTY_DRAFT, 't1', 'c1', 'a'));
    draft = staged(cell(draft, 't1', 'c1', 'b'));
    expect(changesOf(draft)).toEqual([
      { kind: 'update', rowToken: 't1', values: { c1: value('b') } }
    ]);
    draft = staged(cell(draft, 't1', 'c1', 'old'));
    expect(pendingCount(draft)).toBe(0);
    // NULL back to a NULL read is no change too.
    const nulled = staged(
      setCell(EMPTY_DRAFT, EDIT, { rowToken: 't1', columnId: 'c1', read: null }, { kind: 'null' })
    );
    expect(pendingCount(nulled)).toBe(0);
    // Revert takes one cell back.
    draft = staged(cell(staged(cell(EMPTY_DRAFT, 't0', 'c1', 'x')), 't0', 'c2', '1'));
    expect(changesOf(revertCell(draft, 't0', 'c1'))).toEqual([
      { kind: 'update', rowToken: 't0', values: { c2: value('1') } }
    ]);
  });

  it('a deleted row loses its cell changes, and removing a new row removes its draft', () => {
    let draft = staged(cell(EMPTY_DRAFT, 't1', 'c1', 'a'));
    draft = staged(deleteRows(draft, EDIT, ['t1', 't2']));
    expect(changesOf(draft)).toEqual([
      { kind: 'delete', rowToken: 't1' },
      { kind: 'delete', rowToken: 't2' }
    ]);
    expect(cell(draft, 't1', 'c1', 'b')).toEqual({
      ok: false,
      reason: 'The row is marked for deletion. Undo the deletion first.'
    });
    draft = undoDelete(draft, 't2');
    draft = staged(addRow(draft, EDIT, 'n1'));
    draft = staged(setNewValue(draft, EDIT, { draftId: 'n1', fieldId: 'a1' }, value('9')));
    expect(pendingCount(draft)).toBe(2);
    draft = removeNewRow(draft, 'n1');
    expect(changesOf(draft)).toEqual([{ kind: 'delete', rowToken: 't1' }]);
  });

  it('binds each change to its row token, whatever the order of the rows', () => {
    // The draft holds no row place: a change made on `t2` stays on `t2`.
    const draft = staged(cell(EMPTY_DRAFT, 't2', 'c2', '5'));
    const reordered: EditableResult = { ...EDIT, rowTokens: ['t2', 't0', 't1'] };
    expect(
      changesOf(
        staged(setCell(draft, reordered, { rowToken: 't2', columnId: 'c1', read: 'o' }, value('n')))
      )
    ).toEqual([{ kind: 'update', rowToken: 't2', values: { c2: value('5'), c1: value('n') } }]);
  });

  it('refuses a key column, an unknown row, a delete of a row it may not delete, and a refused Add row', () => {
    expect(cell(EMPTY_DRAFT, 't0', 'c0', '7')).toEqual({
      ok: false,
      reason: 'A primary key value cannot be changed here.'
    });
    expect(cell(EMPTY_DRAFT, 'forged', 'c1', '7').ok).toBe(false);
    // A cut value cannot be edited from its prefix.
    expect(
      setCell(
        EMPTY_DRAFT,
        EDIT,
        {
          rowToken: 't0',
          columnId: 'c1',
          read: { kind: 'truncated', prefix: 'ab', originalBytes: 9 }
        },
        value('x')
      )
    ).toEqual({ ok: false, reason: CUT_VALUE_TEXT });
    // A delete of N rows is refused whole when one is not in the result.
    expect(deleteRows(EMPTY_DRAFT, EDIT, ['t0', 'forged']).ok).toBe(false);
    expect(deleteRows(EMPTY_DRAFT, { ...EDIT, canDelete: false }, ['t0'])).toEqual({
      ok: false,
      reason: 'The login may not delete rows here.'
    });
    expect(
      addRow(EMPTY_DRAFT, { ...EDIT, insert: { fields: [], refusal: 'required-column' } }, 'n')
    ).toEqual({ ok: false, reason: 'A required column cannot be written by this login.' });
    const row = staged(addRow(EMPTY_DRAFT, EDIT, 'n'));
    expect(setNewValue(row, EDIT, { draftId: 'n', fieldId: 'a1' }, { kind: 'default' })).toEqual({
      ok: false,
      reason: 'id has no default and needs a value.'
    });
    expect(setNewValue(row, EDIT, { draftId: 'n', fieldId: 'a9' }, value('1')).ok).toBe(false);
  });

  it('stages nothing past the limits: 100 changes, 1 MiB a value, 4 MiB together', () => {
    const tokens = Array.from({ length: PG_MUTATION_LIMITS.changes + 1 }, (_, i) => `t${i}`);
    const wide: EditableResult = { ...EDIT, rowTokens: tokens };
    const full = staged(deleteRows(EMPTY_DRAFT, wide, tokens.slice(0, PG_MUTATION_LIMITS.changes)));
    const over = deleteRows(full, wide, [tokens[PG_MUTATION_LIMITS.changes]!]);
    expect(over.ok).toBe(false);
    // An oversized paste stages nothing: the draft before it stays as it was.
    expect(pendingCount(full)).toBe(PG_MUTATION_LIMITS.changes);
    const big = 'x'.repeat(PG_MUTATION_LIMITS.cellBytes + 1);
    expect(cell(EMPTY_DRAFT, 't0', 'c1', big)).toEqual({
      ok: false,
      reason: 'A value is over 1 MiB.'
    });
    const almost = 'y'.repeat(PG_MUTATION_LIMITS.cellBytes);
    let draft = EMPTY_DRAFT;
    for (const token of ['t0', 't1', 't2', 't3']) {
      const answer = setCell(
        draft,
        { ...EDIT, rowTokens: ['t0', 't1', 't2', 't3', 't4'] },
        { rowToken: token, columnId: 'c1', read: 'o' },
        value(almost)
      );
      draft = staged(answer);
    }
    expect(
      setCell(
        draft,
        { ...EDIT, rowTokens: ['t0', 't1', 't2', 't3', 't4'] },
        { rowToken: 't4', columnId: 'c1', read: 'o' },
        value('z')
      )
    ).toEqual({
      ok: false,
      reason: 'The changes are over 4 MiB together. Review and apply some first.'
    });
  });

  it('copies the draft by key values and column names, never by token, as SQL literals', () => {
    let draft = staged(cell(EMPTY_DRAFT, 't1', 'c1', 'it\'s "new"'));
    draft = staged(deleteRows(draft, EDIT, ['t2']));
    draft = staged(addRow(draft, EDIT, 'n1'));
    draft = staged(setNewValue(draft, EDIT, { draftId: 'n1', fieldId: 'a1' }, value('9')));
    draft = staged(setNewValue(draft, EDIT, { draftId: 'n1', fieldId: 'a2' }, { kind: 'null' }));
    const text = draftText(draft, EDIT, (token) => `id = ${token === 't1' ? 2 : 3}`);
    expect(text).toBe(
      [
        'Changes to sales.orders:',
        "- Update id = 2: note = 'it''s \"new\"'",
        '- Delete id = 3',
        '- New row: id = 9, note = NULL'
      ].join('\n')
    );
    expect(text).not.toMatch(/t1|t2|n1/);
  });
});

describe('sqlLiteral', () => {
  it('writes a number or a boolean as it is, and any other text in single quotes', () => {
    expect(sqlLiteral('1042', 'integer')).toBe('1042');
    expect(sqlLiteral('9007199254740993', 'bigint')).toBe('9007199254740993');
    expect(sqlLiteral('12.50', 'numeric(12,2)')).toBe('12.50');
    expect(sqlLiteral('1e3', 'double precision')).toBe('1e3');
    expect(sqlLiteral('true', 'boolean')).toBe('true');
    // SQLite's types are as the table declares them, in any case.
    expect(sqlLiteral('3', 'INTEGER', 'sqlite')).toBe('3');
    expect(sqlLiteral('0.1', 'REAL', 'sqlite')).toBe('0.1');
    expect(sqlLiteral('3', 'TEXT', 'sqlite')).toBe("'3'");
    // A SQLite BOOL column's true is 1, as the grid stages it; a text stays quoted.
    expect(sqlLiteral('1', 'BOOLEAN', 'sqlite')).toBe('1');
    expect(sqlLiteral('yes', 'BOOLEAN', 'sqlite')).toBe("'yes'");
    // A SQLite name in double quotes: `order` is a keyword.
    expect(sqlName('order', 'sqlite')).toBe('"order"');
    expect(sqlName('order', 'postgresql')).toBe('order');
    expect(sqlLiteral('T-1002', 'text')).toBe("'T-1002'");
    expect(sqlLiteral('NULL', 'character varying(20)')).toBe("'NULL'");
    expect(sqlLiteral('a5f0c', 'uuid')).toBe("'a5f0c'");
    // A type that only starts like a number type is text: `integer[]` is an array.
    expect(sqlLiteral('{1,2}', 'integer[]')).toBe("'{1,2}'");
  });

  it('doubles each single quote', () => {
    expect(sqlLiteral("it's", 'text')).toBe("'it''s'");
  });
});

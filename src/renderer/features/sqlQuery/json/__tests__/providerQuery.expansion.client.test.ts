import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  cellKey,
  createJsonExpansion
} from '@renderer/features/sqlQuery/json/providerQuery.expansion';
import type { PgEditValue } from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/**
 * The open JSON cells of a SQL grid: MongoDB's `toggleRowExpansion` over the rows of a SQL result,
 * one panel a row, under its row, closed by other rows at the places.
 */

const column = (ordinal: number, name: string, category: SqlColumn['category']) =>
  ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid: 3802,
    typeName: 'jsonb',
    format: 'postgres-text',
    category
  }) as SqlColumn;

const COLUMNS = [column(0, 'id', 'integer'), column(1, 'doc', 'json'), column(2, 'raw', 'json')];
const ROWS: SqlCell[][] = [
  ['1', '{"a": 1}', '[1, 2]'],
  ['2', '"scalar"', '{"k": 1, "k": 2}'],
  ['3', '{"b": {"c": true}}', null]
];

function setup() {
  const pageIndexes = signal<readonly number[]>([0, 1, 2]);
  const host = defineController((ctx) =>
    createJsonExpansion(ctx, {
      columns: signal(COLUMNS),
      rows: signal(ROWS),
      pageIndexes
    })
  );
  const c = createTestController(host, { deps: {} as never, props: undefined as never });
  return { expansion: c.api, pageIndexes };
}

describe('createJsonExpansion', () => {
  it('reads the JSON cells of the page once, by row and column', () => {
    const { expansion } = setup();
    const cells = expansion.jsonCells.peek();
    expect([...cells.values()].map((cell) => cell.kind)).toEqual([
      'expandable',
      'expandable',
      'scalar',
      'unreadable',
      'expandable'
    ]);
    expect(expansion.expandableValue(0, 'c1')).toEqual({ a: 1 });
    expect(expansion.expandableValue(1, 'c1')).toBeUndefined();
    expect(expansion.expandableValue(0, 'c0')).toBeUndefined();
  });

  it('opens a panel under its row, and the open row closes on a click of any of its cells', () => {
    const { expansion } = setup();
    expansion.toggle(0, 'c1');
    expect(expansion.entries.peek()).toEqual([
      { type: 'row', offset: 0, rowIndex: 0 },
      { type: 'expanded', rowIndex: 0, columnId: 'c1', value: { a: 1 } },
      { type: 'row', offset: 1, rowIndex: 1 },
      { type: 'row', offset: 2, rowIndex: 2 }
    ]);
    // MongoDB's rule: an open row closes, whichever cell of it is clicked.
    expansion.toggle(0, 'c2');
    expect(expansion.expanded.peek().size).toBe(0);
    expansion.toggle(0, 'c2');
    expect(expansion.expanded.peek().get(0)).toBe('c2');
  });

  it('does nothing for a cell that does not expand', () => {
    const { expansion } = setup();
    expansion.toggle(1, 'c1');
    expansion.toggle(1, 'c2');
    expansion.toggle(2, 'c2');
    expansion.toggle(0, 'c0');
    expect(expansion.expanded.peek().size).toBe(0);
    expect(expansion.entries.peek()).toHaveLength(3);
  });

  it('keeps a dragged height until the panel closes', () => {
    const { expansion } = setup();
    expansion.toggle(2, 'c1');
    expansion.setHeights((prev) => new Map(prev).set(2, 300));
    expect(expansion.heights.peek().get(2)).toBe(300);
    expansion.toggle(2, 'c1');
    expect(expansion.heights.peek().has(2)).toBe(false);
  });

  it('closes every panel when other rows take the places: a page, a sort, a result', () => {
    const { expansion, pageIndexes } = setup();
    expansion.toggle(0, 'c1');
    expansion.toggle(2, 'c1');
    expansion.setHeights(new Map([[2, 250]]));
    pageIndexes.set([2, 1, 0]);
    expect(expansion.expanded.peek().size).toBe(0);
    expect(expansion.heights.peek().size).toBe(0);
    expect(expansion.entries.peek().every((entry) => entry.type === 'row')).toBe(true);
  });
});

describe('the staged text of a cell', () => {
  it('a staged JSON text expands, an open tree shows it, NULL has none, Discard reads the read again', () => {
    const { expansion } = setup();
    const staged = signal<ReadonlyMap<string, PgEditValue>>(new Map());
    expansion.useStaged((rowIndex, columnId) => staged.value.get(`${rowIndex}:${columnId}`));
    expansion.toggle(0, 'c1');
    expect(expansion.entries.peek()[1]).toMatchObject({ type: 'expanded', value: { a: 1 } });
    staged.set(new Map([['0:c1', { kind: 'value', text: '{"a": 2, "b": [1]}' }]]));
    expect(expansion.entries.peek()[1]).toMatchObject({ value: { a: 2, b: [1] } });
    // A scalar cell staged as an object expands now.
    staged.set(new Map([['1:c1', { kind: 'value', text: '{"x": true}' }]]));
    expect(expansion.expandableValue(1, 'c1')).toEqual({ x: true });
    expect(expansion.entries.peek()[1]).toMatchObject({ value: { a: 1 } });
    // A staged NULL: no tree, and the open panel goes.
    staged.set(new Map([['0:c1', { kind: 'null' }]]));
    expect(expansion.expandableValue(0, 'c1')).toBeUndefined();
    expect(expansion.entries.peek().every((entry) => entry.type === 'row')).toBe(true);
    // Discard: the read's value again.
    staged.set(new Map());
    expect(expansion.expandableValue(0, 'c1')).toEqual({ a: 1 });
  });

  it('a stage reads again only the cell it changed', () => {
    const { expansion } = setup();
    const staged = signal<ReadonlyMap<string, PgEditValue>>(new Map());
    expansion.useStaged((rowIndex, columnId) => staged.value.get(`${rowIndex}:${columnId}`));
    const before = expansion.jsonCells.peek();
    staged.set(new Map([['2:c1', { kind: 'value', text: '[3]' }]]));
    const after = expansion.jsonCells.peek();
    expect(after.get(cellKey(0, 'c1'))).toBe(before.get(cellKey(0, 'c1')));
    expect(after.get(cellKey(2, 'c1'))).not.toBe(before.get(cellKey(2, 'c1')));
    expect(expansion.expandableValue(2, 'c1')).toEqual([3]);
  });
});

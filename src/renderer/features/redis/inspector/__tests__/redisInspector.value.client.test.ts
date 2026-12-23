import {
  atCap,
  cellIdentity,
  INSPECTOR_MAX_ROWS,
  INSPECTOR_MAX_STRING_BYTES,
  joinTables,
  loadedCount,
  mergePage
} from '@renderer/features/redis/inspector/redisInspector.value';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import { describe, expect, it } from 'vitest';

/**
 * The key inspector's value as it grows by Load more: a string's pages join, a table keeps each
 * first cell once, a stream's columns join by name, a one-page value takes the place, and the caps
 * stop Load more.
 */

type Ok = Extract<RedisInspectorRead, { state: 'ok' }>;

const table = (names: string[], rows: SqlCell[][]): TabularPayload => ({
  kind: 'tabular',
  columns: names.map((name, ordinal) => ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeName: 'bulk',
    format: 'redis-text',
    category: 'text'
  })),
  rows,
  completeness: {
    rowsComplete: true,
    valuesComplete: true,
    reason: 'complete',
    continuation: null,
    rerunRequired: false
  }
});

const okRead = (type: string, value: Ok['value']): Ok => ({
  state: 'ok',
  fact: { key: 'k', state: 'ok', type },
  value,
  page: { cursor: '0', next: null, unit: 'items', kept: 0, cut: null },
  observedAt: 1
});

const bulk = (text: string) => ({
  kind: 'bulk' as const,
  bytes: { base64: btoa(text), size: text.length }
});

describe('mergePage', () => {
  it('joins the pages of a string as bytes, and adds their length', () => {
    const first = mergePage(undefined, okRead('string', { shape: 'reply', reply: bulk('ab') }));
    const both = mergePage(first, okRead('string', { shape: 'reply', reply: bulk('cde') }));
    expect(both).toEqual({
      shape: 'string',
      chunks: [new Uint8Array([97, 98]), new Uint8Array([99, 100, 101])],
      length: 5
    });
    expect(loadedCount(both)).toBe(5);
  });

  it('keeps each first cell of a table once: a field HSCAN gives again shows once', () => {
    const first = mergePage(
      undefined,
      okRead('hash', {
        shape: 'table',
        table: table(
          ['field', 'value'],
          [
            ['a', '1'],
            ['b', '2']
          ]
        )
      })
    );
    const both = mergePage(
      first,
      okRead('hash', {
        shape: 'table',
        table: table(
          ['field', 'value'],
          [
            ['b', '2'],
            ['c', '3']
          ]
        ),
        extra: { fieldTtls: 'none' }
      })
    );
    expect(both.shape === 'table' && both.table.rows).toEqual([
      ['a', '1'],
      ['b', '2'],
      ['c', '3']
    ]);
    // The newest page's extra is kept.
    expect(both.shape === 'table' && both.extra).toEqual({ fieldTtls: 'none' });
    expect(loadedCount(both)).toBe(3);
  });

  it('joins a stream page that adds a column, and pads the old rows with a null cell', () => {
    const held = table(['id', 'kind'], [['1-1', 'created']]);
    const next = table(['id', 'order', 'kind', 'kind'], [['1-2', '7', 'paid', 'again']]);
    const joined = joinTables(held, next);
    expect(joined.columns.map((column) => [column.id, column.ordinal, column.name])).toEqual([
      ['c0', 0, 'id'],
      ['c1', 1, 'kind'],
      ['c2', 2, 'order'],
      ['c3', 3, 'kind']
    ]);
    expect(joined.rows).toEqual([
      ['1-1', 'created', null, null],
      ['1-2', 'paid', '7', 'again']
    ]);
  });

  it('marks the values incomplete when a joined cell is cut', () => {
    const cut = { kind: 'truncated' as const, prefix: 'x', originalBytes: 9 };
    const joined = joinTables(
      table(['field', 'value'], [['a', '1']]),
      table(['field', 'value'], [['b', cut]])
    );
    expect(joined.completeness).toMatchObject({ valuesComplete: false, reason: 'value-limit' });
    expect(
      joinTables(table(['f'], [['a']]), table(['f'], [['b']])).completeness.valuesComplete
    ).toBe(true);
  });

  it('a one-page value takes the place of the held one', () => {
    const none = okRead('vectorset', { shape: 'none', infoCommand: 'VINFO' });
    expect(mergePage({ shape: 'string', chunks: [], length: 0 }, none)).toEqual(none.value);
    const json = okRead('ReJSON-RL', { shape: 'reply', reply: bulk('{}') });
    expect(mergePage(undefined, json)).toEqual(json.value);
  });
});

describe('the caps', () => {
  it('stop a table at 50,000 rows and a string at 16 MiB', () => {
    const many = (from: number, n: number) =>
      table(
        ['field'],
        Array.from({ length: n }, (_, i) => [`f${from + i}`])
      );
    const full = joinTables(many(0, 10), many(10, INSPECTOR_MAX_ROWS));
    expect(full.rows.length).toBe(INSPECTOR_MAX_ROWS);
    expect(atCap({ shape: 'table', table: full })).toBe(true);
    expect(atCap({ shape: 'table', table: many(0, 10) })).toBe(false);
    expect(atCap({ shape: 'string', chunks: [], length: INSPECTOR_MAX_STRING_BYTES })).toBe(true);
    expect(atCap({ shape: 'string', chunks: [], length: INSPECTOR_MAX_STRING_BYTES - 1 })).toBe(
      false
    );
    expect(atCap(undefined)).toBe(false);
  });
});

describe('cellIdentity', () => {
  it("keeps each hash row's field TTL read across pages", () => {
    const hash = (rows: SqlCell[][], fieldTtls: 'read' | 'denied') =>
      okRead('hash', {
        shape: 'table',
        table: table(fieldTtls === 'read' ? ['field', 'value', 'ttl'] : ['field', 'value'], rows),
        extra: { fieldTtls }
      });
    const first = mergePage(undefined, hash([['a', '1', '5000']], 'read'), 100);
    expect(first).toMatchObject({ fieldTtlReads: [{ readAt: 100 }] });
    // A Load more page whose TTLs were denied: its rows are not read, and a row seen again
    // keeps its first read.
    const second = mergePage(
      first,
      hash(
        [
          ['a', '1'],
          ['b', '2']
        ],
        'denied'
      ),
      200
    );
    expect(second).toMatchObject({
      fieldTtlReads: [{ readAt: 100 }, { unread: 'denied' }]
    });
    const third = mergePage(second, hash([['c', '3', null]], 'read'), 300);
    expect(third.shape === 'table' && third.table.rows).toEqual([
      ['a', '1', '5000'],
      ['b', '2', null],
      ['c', '3', null]
    ]);
    expect(third).toMatchObject({
      fieldTtlReads: [{ readAt: 100 }, { unread: 'denied' }, { readAt: 300 }]
    });
    // A table of another type keeps no reads.
    const set = mergePage(
      undefined,
      okRead('set', { shape: 'table', table: table(['member'], [['m']]) })
    );
    expect(set).not.toHaveProperty('fieldTtlReads');
  });

  it('keeps a text, a hex cell, a cut cell and null apart', () => {
    const ids = [
      cellIdentity('ff'),
      cellIdentity({ kind: 'bytes', hex: 'ff', originalBytes: 1 }),
      cellIdentity({ kind: 'truncated', prefix: 'ff', originalBytes: 9 }),
      cellIdentity(null),
      cellIdentity({ kind: 'bytes', hex: 'ff', originalBytes: 2 })
    ];
    expect(new Set(ids).size).toBe(5);
  });
});

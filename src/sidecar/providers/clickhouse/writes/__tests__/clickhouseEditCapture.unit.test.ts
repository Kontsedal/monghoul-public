import { describe, expect, it } from 'bun:test';
import type { SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import {
  type ClickhouseEditQuery,
  captureClickhouseEdit
} from '@sidecar/providers/clickhouse/writes/clickhouseEditCapture';
import { rejection } from '@tests/helpers/rejection';

/**
 * The edit capture of a ClickHouse read: the engine, the column map, the key, the row facts, the
 * probe of shared keys, the budget and a stop, over a fake query.
 */

const column = (i: number, name: string, typeName: string, category = 'text'): SqlColumn =>
  ({ id: `c${i}`, ordinal: i, name, typeName, format: 'clickhouse-json', category }) as SqlColumn;

const TABLE_ROW = (
  engine = 'MergeTree',
  sortingKey = 'id',
  engineFull = `${engine} ORDER BY id`
) => [engine, engineFull, 'region', sortingKey, sortingKey, ''];

/** `system.columns` rows: name, type, position, default kind, expression, four flags. */
const ATTRS = [
  ['id', 'UInt32', '1', '', '', '0', '1', '1', '0'],
  ['region', 'String', '2', '', '', '1', '0', '0', '0'],
  ['name', 'String', '3', '', '', '0', '0', '0', '0'],
  ['calc', 'String', '4', 'ALIAS', "concat(name, '!')", '0', '0', '0', '0'],
  ['tags', 'Array(String)', '5', '', '', '0', '0', '0', '0']
];

const COLUMNS = [
  column(0, 'id', 'UInt32', 'integer'),
  column(1, 'region', 'String'),
  column(2, 'name', 'String'),
  column(3, 'tags', 'Array(String)', 'array')
];

function fake(
  over: {
    table?: (string | null)[] | null;
    attrs?: string[][];
    shared?: string[][];
    /** The count of row policies, or `denied` for a user with no grant on them. */
    policies?: string | 'denied';
  } = {}
) {
  const sent: string[] = [];
  const query: ClickhouseEditQuery = async (text) => {
    sent.push(text);
    if (text.includes('FROM system.tables')) {
      return over.table === null ? [] : [over.table ?? TABLE_ROW()];
    }
    if (text.includes('FROM system.columns')) return over.attrs ?? ATTRS;
    if (text.includes('FROM system.row_policies')) {
      if (over.policies === 'denied') throw new Error('Code: 497. ACCESS_DENIED');
      return [[over.policies ?? '0']];
    }
    return over.shared ?? [];
  };
  return { query, sent };
}

const run = (
  query: ClickhouseEditQuery,
  over: {
    rows?: SqlCell[][];
    columns?: SqlColumn[];
    userReadonly?: number;
    now?: () => number;
  } = {}
) =>
  captureClickhouseEdit({
    query,
    userReadonly: over.userReadonly ?? 0,
    select: { database: 'events', table: 'hits', columns: '*' },
    columns: over.columns ?? COLUMNS,
    rows: over.rows ?? [
      ['1', 'eu', 'a', '[]'],
      ['2', 'us', 'b', '[]']
    ],
    timezone: 'UTC',
    deadlineAt: Date.now() + 30_000,
    signal: new AbortController().signal,
    ...(over.now ? { now: over.now } : {})
  });

describe('captureClickhouseEdit', () => {
  it('maps the columns, gives each its reason, and probes the loaded keys once', async () => {
    const { query, sent } = fake();
    const outcome = await run(query);
    if (!outcome.ok) throw new Error(outcome.refusal);
    const { capture } = outcome;
    expect(capture.relation).toEqual({ schema: 'events', name: 'hits' });
    expect(capture.columns.map((c) => [c.name, c.attnum, c.refusal])).toEqual([
      ['id', 1, 'key'],
      ['region', 2, 'partition-key'],
      ['name', 3, null],
      ['tags', 5, 'type']
    ]);
    expect(capture.keyColumns).toEqual([{ name: 'id', type: 'UInt32', resultIndex: 0 }]);
    expect(capture.rows.map((row) => row.key)).toEqual([['1'], ['2']]);
    // The ALIAS column is not in Add row; Array is a type the form cannot take.
    expect(capture.insert.fields.map((field) => field.name)).toEqual(['id', 'region', 'name']);
    expect(capture.insert.refusal).toBe('required-column');
    expect(sent).toHaveLength(4);
    expect(sent[2]).toContain('FROM system.row_policies');
    expect(capture.rowPolicy).toBeUndefined();
    expect(sent[3]).toBe(
      'SELECT `id`, count() AS n FROM `events`.`hits` WHERE `id` IN (1, 2) GROUP BY `id` HAVING n > 1'
    );
    expect(capture.rowRefusals.size).toBe(0);
  });

  it('marks a shared key and a key that can be bytes; the probe skips the second', async () => {
    const attrs = ATTRS.map((row) =>
      row[0] === 'name' ? ['name', 'String', '3', '', '', '0', '1', '1', '0'] : row
    );
    const { query, sent } = fake({
      table: TABLE_ROW('MergeTree', '(id, name)'),
      attrs,
      shared: [['2', 'b', '2']]
    });
    const outcome = await run(query, {
      rows: [
        ['1', 'eu', '\\x41', '[]'],
        ['2', 'us', 'b', '[]'],
        ['3', 'us', 'c', '[]']
      ]
    });
    if (!outcome.ok) throw new Error(outcome.refusal);
    expect([...outcome.capture.rowRefusals]).toEqual([
      [0, 'ambiguous-key'],
      [1, 'duplicate-key']
    ]);
    // The keys go in the probe in key order; the bytes key does not.
    expect(sent[3]).toContain("WHERE (`id`, `name`) IN ((2, 'b'), (3, 'c'))");
  });

  it('a NULL or cut key cell makes its own row read-only, and the probe skips it', async () => {
    const { query, sent } = fake();
    const outcome = await run(query, {
      rows: [
        ['1', 'eu', 'a', '[]'],
        [null, 'eu', 'b', '[]'],
        [{ kind: 'truncated', prefix: '12', originalBytes: 2_000_000 }, 'us', 'c', '[]'],
        ['2', 'us', 'd', '[]']
      ]
    });
    if (!outcome.ok) throw new Error(outcome.refusal);
    expect([...outcome.capture.rowRefusals]).toEqual([
      [1, 'unknown-key'],
      [2, 'unknown-key']
    ]);
    expect(sent[3]).toContain('IN (1, 2)');
  });

  it('a key text two loaded rows share, and a key time in a repeated hour, are refused', async () => {
    const loaded = fake();
    const twice = await run(loaded.query, {
      rows: [
        ['1', 'eu', 'a', '[]'],
        ['1', 'us', 'b', '[]'],
        ['2', 'us', 'c', '[]']
      ]
    });
    if (!twice.ok) throw new Error(twice.refusal);
    expect([...twice.capture.rowRefusals]).toEqual([
      [0, 'duplicate-key'],
      [1, 'duplicate-key']
    ]);
    // Only the key no loaded row shares goes in the probe.
    expect(loaded.sent[3]).toContain('IN (2)');

    // 2024-10-27 02:30 happens twice in Berlin: the text names two instants.
    const timeAttrs = (type: string) =>
      ATTRS.map((row) => (row[0] === 'id' ? ['id', type, '1', '', '', '0', '1', '1', '0'] : row));
    for (const type of [
      "DateTime('Europe/Berlin')",
      'DateTime',
      "DateTime64(3, 'Europe/Berlin')"
    ]) {
      const { query } = fake({ attrs: timeAttrs(type) });
      const zoned = await captureClickhouseEdit({
        query,
        userReadonly: 0,
        select: { database: 'events', table: 'hits', columns: '*' },
        columns: [column(0, 'id', type, 'datetime'), ...COLUMNS.slice(1)],
        rows: [
          ['2024-10-27 02:30:00', 'eu', 'a', '[]'],
          ['2024-10-27 03:30:00', 'eu', 'b', '[]']
        ],
        // A type with no zone is read in the session's zone.
        timezone: 'Europe/Berlin',
        deadlineAt: Date.now() + 30_000,
        signal: new AbortController().signal
      });
      if (!zoned.ok) throw new Error(`${type}: ${zoned.refusal}`);
      expect({ type, refusals: [...zoned.capture.rowRefusals] }).toEqual({
        type,
        refusals: [[0, 'ambiguous-key']]
      });
    }
  });

  it('1,000 loaded keys are one probe, and a long probe raises max_query_size', async () => {
    const rows = (count: number) =>
      Array.from({ length: count }, (_, i): SqlCell[] => [String(i + 1), 'eu', 'a', '[]']);
    const thousand = fake();
    const one = await run(thousand.query, { rows: rows(1000) });
    if (!one.ok) throw new Error(one.refusal);
    // Three reads of the table's facts, then one probe: ten probes passed a remote server's 2 s.
    expect(thousand.sent).toHaveLength(4);
    const more = fake();
    await run(more.query, { rows: rows(1001) });
    expect(more.sent).toHaveLength(5);
    // A String key of 300 bytes: a probe holds keys up to 256 KiB, the server's default, so the
    // first of two probes is past it with its SELECT and sends a larger one.
    const attrs = ATTRS.map((row) =>
      row[0] === 'name' ? ['name', 'String', '3', '', '', '0', '1', '1', '0'] : row
    );
    const pinned: (Readonly<Record<string, string | number>> | undefined)[] = [];
    const base = fake({ table: TABLE_ROW('MergeTree', '(id, name)'), attrs });
    const query: ClickhouseEditQuery = async (text, step, options) => {
      pinned.push(options.pinned);
      return base.query(text, step, options);
    };
    const long = await run(query, {
      rows: Array.from({ length: 900 }, (_, i): SqlCell[] => [
        String(i + 1),
        'eu',
        'n'.repeat(300),
        '[]'
      ])
    });
    if (!long.ok) throw new Error(long.refusal);
    expect(base.sent).toHaveLength(5);
    expect(pinned.slice(0, 3)).toEqual([undefined, undefined, undefined]);
    expect(Number(pinned[3]?.['max_query_size'])).toBeGreaterThan(262_144);
    expect(pinned[4]).toBeUndefined();
  });

  it('a table with a row policy is refused; a user who cannot read the policies may edit, with the note', async () => {
    const policed = fake({ policies: '1' });
    expect(await run(policed.query)).toEqual({ ok: false, refusal: 'row-policy' });
    // A policy of the table, or of every table of its database.
    expect(policed.sent[2]).toBe(
      "SELECT count() FROM system.row_policies\nWHERE database = 'events' AND (table = 'hits' OR table = '')"
    );
    // No probe of the keys: the refusal comes first.
    expect(policed.sent).toHaveLength(3);
    const denied = await run(fake({ policies: 'denied' }).query);
    if (!denied.ok) throw new Error(denied.refusal);
    expect(denied.capture.rowPolicy).toBe('unread');
  });

  it('refuses before any request for a readonly server user, and by the table and the key', async () => {
    const none = fake();
    expect(await run(none.query, { userReadonly: 2 })).toEqual({ ok: false, refusal: 'read-only' });
    expect(none.sent).toEqual([]);
    expect(await run(fake({ table: TABLE_ROW('Memory', '') }).query)).toEqual({
      ok: false,
      refusal: 'engine'
    });
    expect(await run(fake({ table: TABLE_ROW('MergeTree', 'tuple()') }).query)).toEqual({
      ok: false,
      refusal: 'no-key'
    });
    expect(await run(fake({ table: null }).query)).toEqual({ ok: false, refusal: 'capture' });
    // A key column left out of the result.
    expect(
      await run(fake().query, {
        columns: [column(0, 'name', 'String')],
        rows: [['a']]
      })
    ).toEqual({ ok: false, refusal: 'key-columns' });
    // A column whose type text differs from the table's.
    expect(
      await run(fake().query, {
        columns: [column(0, 'id', 'UInt64', 'integer')],
        rows: [['1']]
      })
    ).toEqual({ ok: false, refusal: 'columns' });
    // An engine argument that names no column.
    expect(
      await run(
        fake({
          table: TABLE_ROW('ReplacingMergeTree', 'id', 'ReplacingMergeTree(nosuch) ORDER BY id')
        }).query
      )
    ).toEqual({ ok: false, refusal: 'engine' });
  });

  it('a passed budget or a request error is capture; a stop ends the capture as a stop', async () => {
    let time = 0;
    const slow: ClickhouseEditQuery = async (text) => {
      time += 1500;
      return fake().query(text, 0, { deadlineAt: 0 });
    };
    expect(await run(slow, { now: () => time })).toEqual({ ok: false, refusal: 'capture' });
    const failing: ClickhouseEditQuery = async () => {
      throw new Error('boom');
    };
    expect(await run(failing)).toEqual({ ok: false, refusal: 'capture' });
    const control = new AbortController();
    const stopped: ClickhouseEditQuery = async () => {
      control.abort();
      throw new Error('aborted');
    };
    const error = await rejection(
      captureClickhouseEdit({
        query: stopped,
        userReadonly: 0,
        select: { database: 'events', table: 'hits', columns: '*' },
        columns: COLUMNS,
        rows: [],
        timezone: null,
        deadlineAt: Date.now() + 30_000,
        signal: control.signal
      })
    );
    expect((error as Error).message).toBe('aborted');
  });
});

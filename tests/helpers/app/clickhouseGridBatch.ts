/**
 * A small ClickHouse grid edit for the unit tests of the grid edits: the table `shop.items`
 * (MergeTree, sorting key `id`), the read's capture of three rows, its snapshot, and a fake server
 * that answers the edit reads (`system.tables`, `system.columns`, the check and the read after) and
 * the writes.
 */

import type { PgEditValue, PgRowChange } from '@shared/providers/postgresql/postgresqlEdit';
import type { ClickhouseLease } from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import type { ClickhouseAnswer } from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { CLICKHOUSE_READ_FORMAT } from '@sidecar/providers/clickhouse/run/clickhouseReads';
import {
  type ClickhouseEditAttribute,
  type ClickhouseEditCapture,
  type ClickhouseEditTable,
  editFingerprint
} from '@sidecar/providers/clickhouse/writes/clickhouseEditCapture';
import type { EditSnapshot } from '@sidecar/providers/sql/writes/sqlEditSnapshots';

export const TABLE: ClickhouseEditTable = {
  engine: 'MergeTree',
  engineFull: 'MergeTree ORDER BY id SETTINGS index_granularity = 8192',
  partitionKey: '',
  sortingKey: 'id',
  primaryKey: 'id',
  samplingKey: ''
};

const attribute = (
  name: string,
  type: string,
  position: number,
  key = false
): ClickhouseEditAttribute => ({
  name,
  type,
  position,
  defaultKind: '',
  defaultExpression: '',
  inPartitionKey: false,
  inSortingKey: key,
  inPrimaryKey: key,
  inSamplingKey: false
});

export const ATTRIBUTES: ClickhouseEditAttribute[] = [
  attribute('id', 'UInt32', 1, true),
  attribute('qty', 'Int64', 2),
  attribute('note', 'Nullable(String)', 3),
  attribute('price', 'Decimal(9, 2)', 4)
];

export const FINGERPRINT = editFingerprint(TABLE, ATTRIBUTES);

/** The read's rows: `[id, qty, note, price]` as the read's cell texts. */
export const ROWS: (string | null)[][] = [
  ['1', '5', 'a', '1.50'],
  ['2', '6', null, '2.00'],
  ['3', '7', 'c', '3.25']
];

export const CAPTURE: ClickhouseEditCapture = {
  relation: { schema: 'shop', name: 'items' },
  database: 'shop',
  table: 'items',
  fingerprint: FINGERPRINT,
  keyColumns: [{ name: 'id', type: 'UInt32', resultIndex: 0 }],
  attributes: ATTRIBUTES,
  columnOf: [0, 1, 2, 3],
  columns: ATTRIBUTES.map((a, i) => ({
    columnId: `c${i}`,
    name: a.name,
    attnum: a.position,
    type: a.type,
    refusal: i === 0 ? 'key' : null
  })),
  insert: {
    fields: ATTRIBUTES.map((a, i) => ({
      fieldId: `a${a.position}`,
      name: a.name,
      attnum: a.position,
      type: a.type,
      required: a.name !== 'note',
      hasDefault: false,
      columnId: `c${i}`
    })),
    refusal: null
  },
  canDelete: true,
  rows: ROWS.map((cells) => ({ key: [cells[0] as string], cells })),
  rowRefusals: new Map(),
  timezone: 'UTC'
};

export const SNAPSHOT: EditSnapshot<ClickhouseEditCapture> = {
  operationId: 'read1',
  connectionId: 'ch1',
  revision: 3,
  database: 'shop',
  snapshotId: 'snap',
  createdAt: 0,
  capture: CAPTURE,
  tokens: ['t0', 't1', 't2'],
  rowOf: new Map([
    ['t0', 0],
    ['t1', 1],
    ['t2', 2]
  ]),
  bytes: 1
};

export const v = (text: string): PgEditValue => ({ kind: 'value', text });
export const update = (token: string, values: Record<string, PgEditValue>): PgRowChange => ({
  kind: 'update',
  rowToken: token,
  values: Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      `c${ATTRIBUTES.findIndex((a) => a.name === name)}`,
      value
    ])
  )
});
export const del = (token: string): PgRowChange => ({ kind: 'delete', rowToken: token });
export const insert = (draftId: string, values: Record<string, PgEditValue>): PgRowChange => ({
  kind: 'insert',
  draftId,
  values: Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      `a${(ATTRIBUTES.find((a) => a.name === name) as ClickhouseEditAttribute).position}`,
      value
    ])
  )
});

const enc = new TextEncoder();

function bodyOf(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      if (text !== '') controller.enqueue(enc.encode(text));
      controller.close();
    }
  });
}

const base = (status: number, format: string | null) => ({
  status,
  queryId: 'q',
  summary: null,
  exceptionCode: null,
  exceptionTag: null,
  format,
  timezone: 'UTC'
});

/** A read's answer: the names, the types and each row as JSON. */
export function rowsAnswer(
  names: string[],
  types: string[],
  rows: readonly (readonly (string | number | null)[])[]
): ClickhouseAnswer {
  const lines = [names, types, ...rows].map((line) => JSON.stringify(line)).join('\n');
  return { ...base(200, CLICKHOUSE_READ_FORMAT), body: bodyOf(`${lines}\n`) } as ClickhouseAnswer;
}

/** A write's empty answer. */
export const doneAnswer = (): ClickhouseAnswer =>
  ({ ...base(200, 'TabSeparated'), body: bodyOf('') }) as ClickhouseAnswer;

/** A server error. */
export const errorAnswer = (code: number, name: string): ClickhouseAnswer =>
  ({
    ...base(500, 'TabSeparated'),
    exceptionCode: code,
    body: bodyOf(`Code: ${code}. DB::Exception: It failed. (${name}) (version 26.8.34.13)`)
  }) as ClickhouseAnswer;

/** The table's rows as the server holds them, as the check and the read after give them. */
export function tableRows(rows: readonly (readonly (string | null)[])[]): ClickhouseAnswer {
  // A number keeps its text as the server wrote it (`1.50`), so it is written as raw JSON.
  const lines = [
    JSON.stringify(ATTRIBUTES.map((a) => a.name)),
    JSON.stringify(ATTRIBUTES.map((a) => a.type)),
    ...rows.map(
      (row) =>
        `[${row.map((cell, i) => (cell === null ? 'null' : i === 2 ? JSON.stringify(cell) : cell)).join(',')}]`
    )
  ];
  return {
    ...base(200, CLICKHOUSE_READ_FORMAT),
    body: bodyOf(`${lines.join('\n')}\n`)
  } as ClickhouseAnswer;
}

/** The facts reads: `system.tables` and `system.columns`, with `attributes` for a changed table. */
export function factsAnswer(
  query: string,
  attributes: readonly ClickhouseEditAttribute[] = ATTRIBUTES
): ClickhouseAnswer | null {
  if (query.startsWith('SELECT engine')) {
    return rowsAnswer(
      ['engine', 'engine_full', 'partition_key', 'sorting_key', 'primary_key', 'sampling_key'],
      ['String', 'String', 'String', 'String', 'String', 'String'],
      [
        [
          TABLE.engine,
          TABLE.engineFull,
          TABLE.partitionKey,
          TABLE.sortingKey,
          TABLE.primaryKey,
          TABLE.samplingKey
        ]
      ]
    );
  }
  if (query.startsWith('SELECT name, type, position')) {
    return rowsAnswer(
      ['name', 'type', 'position', 'default_kind', 'default_expression', 'p', 's', 'k', 'm'],
      ['String', 'String', 'UInt64', 'String', 'String', 'UInt8', 'UInt8', 'UInt8', 'UInt8'],
      attributes.map((a) => [
        a.name,
        a.type,
        a.position,
        a.defaultKind,
        a.defaultExpression,
        a.inPartitionKey ? 1 : 0,
        a.inSortingKey ? 1 : 0,
        a.inPrimaryKey ? 1 : 0,
        a.inSamplingKey ? 1 : 0
      ])
    );
  }
  return null;
}

/** A lease of the fake server. */
export function fakeLease(steps: string[] = []): ClickhouseLease {
  return {
    endpoint: { username: 'monghoul_writer', password: 'secret' } as never,
    userReadonly: 0,
    settings: {},
    signal: new AbortController().signal,
    lifecycle: new AbortController().signal,
    generation: {},
    release: () => steps.push('release')
  };
}

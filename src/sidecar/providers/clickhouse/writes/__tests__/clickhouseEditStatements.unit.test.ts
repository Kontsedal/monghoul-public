import { describe, expect, it } from 'bun:test';
import { CH_MUTATION_LIMITS } from '@shared/providers/clickhouse/clickhouseLimits';
import type { PgEditValue, PgRowChange } from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlEditColumn, SqlInsertField } from '@shared/providers/sql/sqlEdit';
import type {
  ClickhouseEditAttribute,
  ClickhouseEditCapture
} from '@sidecar/providers/clickhouse/writes/clickhouseEditCapture';
import {
  buildClickhouseEditBatch,
  type ClickhouseEditBatchSource,
  EditInputError,
  zonedType
} from '@sidecar/providers/clickhouse/writes/clickhouseEditStatements';
import { EditInputError as PgEditInputError } from '@sidecar/providers/postgresql/writes/postgresqlEditStatements';

/**
 * The statements of a batch of ClickHouse grid changes: one literal a value type, with the strings
 * that try to leave their quotes; the five stages in order; the old-value guard; the canonical
 * order and digest; every limit and every refusal before a statement exists.
 */

type Column = [name: string, type: string, extra?: Partial<ClickhouseEditAttribute>];

const COLUMNS: Column[] = [
  ['region', 'String', { inSortingKey: true, inPrimaryKey: true }],
  ['id', 'UInt32', { inSortingKey: true, inPrimaryKey: true }],
  ['qty', 'Int64'],
  ['note', 'Nullable(String)'],
  ['price', 'Decimal(9, 2)'],
  ['ratio', 'Float32'],
  ['at', 'DateTime'],
  ['at_utc', "DateTime('UTC')"],
  ['status', "Enum8('new' = 1, 'done' = 2)"],
  ['flag', 'Bool'],
  ['day', 'Date'],
  ['uid', 'UUID'],
  ['ip4', 'IPv4'],
  ['ip6', 'IPv6'],
  ['code', 'FixedString(4)'],
  ['tag', 'LowCardinality(String)'],
  ['big', 'Int128'],
  ['d32', 'Date32'],
  ['at64', 'DateTime64(3)'],
  ['made', 'DateTime', { defaultKind: 'DEFAULT', defaultExpression: 'now()' }],
  ['part', 'UInt8', { inPartitionKey: true }],
  ['f64', 'Nullable(Float64)'],
  ['u64', 'UInt64'],
  ['lcn', 'LowCardinality(Nullable(String))']
];

const ATTRIBUTES: ClickhouseEditAttribute[] = COLUMNS.map(([name, type, extra], i) => ({
  name,
  type,
  position: i + 1,
  defaultKind: '',
  defaultExpression: '',
  inPartitionKey: false,
  inSortingKey: false,
  inPrimaryKey: false,
  inSamplingKey: false,
  ...extra
}));

const refusalOf = (a: ClickhouseEditAttribute): SqlEditColumn['refusal'] =>
  a.inSortingKey ? 'key' : a.inPartitionKey ? 'partition-key' : null;

const EDIT_COLUMNS: SqlEditColumn[] = ATTRIBUTES.map((a, i) => ({
  columnId: `c${i}`,
  name: a.name,
  attnum: a.position,
  type: a.type,
  refusal: refusalOf(a),
  ...(a.defaultKind === 'DEFAULT' ? { hasDefault: true } : {})
}));

const FIELDS: SqlInsertField[] = ATTRIBUTES.map((a, i) => {
  const nullable = a.type.includes('Nullable(');
  const hasDefault = a.defaultKind === 'DEFAULT';
  return {
    fieldId: `a${a.position}`,
    name: a.name,
    attnum: a.position,
    type: a.type,
    required: !nullable && !hasDefault,
    hasDefault,
    columnId: `c${i}`
  };
});

/** A loaded row: its key and every cell, with `overrides` by column name. */
const rowOf = (
  region: string,
  id: string,
  overrides: Record<string, string | null | undefined> = {}
) => ({
  key: [region, id],
  cells: ATTRIBUTES.map((a) => {
    if (a.name === 'region') return region;
    if (a.name === 'id') return id;
    if (a.name in overrides) return overrides[a.name];
    return `old ${a.name}`;
  })
});

const CAPTURE: ClickhouseEditCapture = {
  relation: { schema: 'shop', name: 'order lines' },
  database: 'shop',
  table: 'order lines',
  fingerprint: 'f'.repeat(64),
  keyColumns: [
    { name: 'region', type: 'String', resultIndex: 0 },
    { name: 'id', type: 'UInt32', resultIndex: 1 }
  ],
  attributes: ATTRIBUTES,
  columnOf: ATTRIBUTES.map((_, i) => i),
  columns: EDIT_COLUMNS,
  insert: { fields: FIELDS, refusal: null },
  canDelete: true,
  rows: [
    rowOf('eu', '1', { note: null, at: '2026-10-25 14:30:00', at64: '2026-10-25 14:30:00.123' }),
    rowOf('eu', '2', { note: undefined }),
    rowOf('us', '1'),
    rowOf("it's", '7'),
    rowOf('eu', '9')
  ],
  rowRefusals: new Map([[4, 'duplicate-key']]),
  timezone: 'Europe/Berlin'
};

const SOURCE: ClickhouseEditBatchSource = {
  snapshotId: 'snap',
  capture: CAPTURE,
  rowOf: new Map([
    ['t0', 0],
    ['t1', 1],
    ['t2', 2],
    ['t3', 3],
    ['t4', 4]
  ])
};

const v = (text: string): PgEditValue => ({ kind: 'value', text });
const NULL: PgEditValue = { kind: 'null' };
const DEFAULT: PgEditValue = { kind: 'default' };
const col = (name: string) => `c${ATTRIBUTES.findIndex((a) => a.name === name)}`;
const field = (name: string) =>
  `a${(ATTRIBUTES.find((a) => a.name === name) as { position: number }).position}`;

const batch = (changes: PgRowChange[], source: ClickhouseEditBatchSource = SOURCE) =>
  buildClickhouseEditBatch(source, { snapshotId: source.snapshotId, changes });

const refused = (changes: PgRowChange[], snapshotId = 'snap') => {
  try {
    buildClickhouseEditBatch(SOURCE, { snapshotId, changes });
  } catch (error) {
    if (error instanceof EditInputError) return error.message;
    throw error;
  }
  throw new Error('not refused');
};

const update = (token: string, values: Record<string, PgEditValue>): PgRowChange => ({
  kind: 'update',
  rowToken: token,
  values: Object.fromEntries(Object.entries(values).map(([name, value]) => [col(name), value]))
});
const insert = (draftId: string, values: Record<string, PgEditValue>): PgRowChange => ({
  kind: 'insert',
  draftId,
  values: Object.fromEntries(Object.entries(values).map(([name, value]) => [field(name), value]))
});
const del = (token: string): PgRowChange => ({ kind: 'delete', rowToken: token });

/** The values a new row needs: every required column. */
const REQUIRED: Record<string, PgEditValue> = {
  region: v('eu'),
  id: v('100'),
  qty: v('1'),
  price: v('1.00'),
  ratio: v('0.5'),
  at: v('2026-01-01 00:00:00'),
  at_utc: v('2026-01-01 00:00:00'),
  status: v('new'),
  flag: v('true'),
  day: v('2026-01-01'),
  uid: v('00000000-0000-4000-8000-000000000000'),
  ip4: v('10.0.0.1'),
  ip6: v('::1'),
  code: v('abcd'),
  tag: v('t'),
  big: v('1'),
  d32: v('1900-01-01'),
  at64: v('2026-01-01 00:00:00.000'),
  part: v('1'),
  u64: v('1')
};

/** The `UPDATE` command of one set on row t2 (all old values plain text). */
const setOf = (name: string, value: PgEditValue) => {
  const stage = batch([update('t2', { [name]: value })]).stages.find((s) => s.kind === 'update');
  return (stage as { sql: string }).sql;
};
const literalOf = (name: string, text: string) => {
  const sql = setOf(name, v(text));
  const head = `ALTER TABLE \`shop\`.\`order lines\` UPDATE \`${name}\` = `;
  expect(sql.startsWith(head)).toBe(true);
  return sql.slice(head.length, sql.indexOf(" WHERE `region` = 'us'"));
};

/** Reads one ClickHouse string literal at the start of `sql`: its text and what follows it. */
function readStringLiteral(sql: string): { text: string; rest: string } {
  expect(sql[0]).toBe("'");
  const escapes: Record<string, string> = {
    '0': '\0',
    n: '\n',
    r: '\r',
    t: '\t',
    b: '\b',
    f: '\f'
  };
  let text = '';
  for (let i = 1; i < sql.length; i++) {
    const char = sql[i] as string;
    if (char === '\\') {
      const next = sql[i + 1] as string;
      text += escapes[next] ?? next;
      i++;
    } else if (char === "'") {
      return { text, rest: sql.slice(i + 1) };
    } else {
      text += char;
    }
  }
  throw new Error('the literal does not end');
}

describe('buildClickhouseEditBatch: one literal a type', () => {
  it('writes an integer of 64 bits or less bare, and a wider one as a CAST', () => {
    expect(literalOf('qty', '-42')).toBe('-42');
    expect(literalOf('u64', '18446744073709551615')).toBe('18446744073709551615');
    expect(literalOf('big', '170141183460469231731687303715884105727')).toBe(
      "CAST('170141183460469231731687303715884105727' AS Int128)"
    );
  });

  it('casts a Decimal, a Float, a Bool, a Date, a UUID, an IP and an enum label', () => {
    expect(literalOf('price', '12.50')).toBe("CAST('12.50' AS Decimal(9, 2))");
    expect(literalOf('ratio', '0.1')).toBe("CAST('0.1' AS Float32)");
    expect(literalOf('ratio', '-inf')).toBe("CAST('-inf' AS Float32)");
    expect(literalOf('f64', 'nan')).toBe("CAST('nan' AS Nullable(Float64))");
    expect(literalOf('flag', 'false')).toBe("CAST('false' AS Bool)");
    expect(literalOf('day', '2026-02-28')).toBe("CAST('2026-02-28' AS Date)");
    expect(literalOf('d32', '1900-01-01')).toBe("CAST('1900-01-01' AS Date32)");
    expect(literalOf('uid', '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f')).toBe(
      "CAST('0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f' AS UUID)"
    );
    expect(literalOf('ip4', '192.168.0.1')).toBe("CAST('192.168.0.1' AS IPv4)");
    expect(literalOf('ip6', 'fe80::1')).toBe("CAST('fe80::1' AS IPv6)");
    expect(literalOf('status', 'done')).toBe("CAST('done' AS Enum8('new' = 1, 'done' = 2))");
  });

  it('casts a DateTime with no zone in the read zone, and keeps a zone of its own', () => {
    expect(literalOf('at', '2026-10-25 14:30:00')).toBe(
      "CAST('2026-10-25 14:30:00' AS DateTime('Europe/Berlin'))"
    );
    expect(literalOf('at_utc', '2026-10-25 14:30:00')).toBe(
      "CAST('2026-10-25 14:30:00' AS DateTime('UTC'))"
    );
    expect(literalOf('at64', '2026-10-25 14:30:00.125')).toBe(
      "CAST('2026-10-25 14:30:00.125' AS DateTime64(3, 'Europe/Berlin'))"
    );
    expect(zonedType('Nullable(DateTime)', 'UTC')).toBe("Nullable(DateTime('UTC'))");
    expect(zonedType('DateTime', null)).toBe('DateTime');
    expect(zonedType('String', 'UTC')).toBe('String');
  });

  it('quotes a String, a FixedString and a LowCardinality string', () => {
    expect(literalOf('code', 'ab')).toBe("'ab'");
    expect(literalOf('tag', 'x')).toBe("'x'");
    expect(literalOf('lcn', 'y')).toBe("'y'");
    expect(literalOf('note', '')).toBe("''");
  });

  it('keeps every injection string inside its quotes, and reads back as the same text', () => {
    const texts = [
      "it's",
      "x'; DROP TABLE t; --",
      'a\\',
      "\\'",
      'nul\0byte',
      'line\nbreak\r\ttab',
      '\\x41\\x00',
      '*/ SELECT 1 /*',
      '-- comment',
      "'' OR 1=1",
      'é and 𝄞'
    ];
    for (const text of texts) {
      const sql = setOf('note', v(text));
      const at = sql.indexOf('`note` = ') + '`note` = '.length;
      const { text: read, rest } = readStringLiteral(sql.slice(at));
      expect(read).toBe(text);
      expect(rest.startsWith(" WHERE `region` = 'us' AND `id` = 1 AND toString(`note`) = ")).toBe(
        true
      );
    }
  });

  it('refuses a text that is no value of its type, with the column name', () => {
    expect(refused([update('t2', { qty: v('1 OR 1=1') })])).toBe('qty needs a whole number.');
    expect(refused([update('t2', { u64: v('-1') })])).toBe(
      'u64 needs a whole number of 0 or more.'
    );
    expect(refused([update('t2', { price: v('1.234') })])).toBe(
      'price takes 2 digits after the point.'
    );
    expect(refused([update('t2', { ratio: v('1e400') })])).toBe('ratio is too large for Float32.');
    expect(refused([update('t2', { flag: v('maybe') })])).toBe('flag needs true or false.');
    expect(refused([update('t2', { day: v('2026-02-30') })])).toBe(
      'day needs a date, as 2026-10-25.'
    );
    expect(refused([update('t2', { uid: v("x' OR '1") })])).toBe('uid needs a UUID.');
    expect(refused([update('t2', { ip4: v('300.0.0.1') })])).toBe('ip4 needs an IPv4 address.');
    expect(refused([update('t2', { ip6: v('fe80::1%eth0') })])).toBe('ip6 needs an IPv6 address.');
    expect(refused([update('t2', { code: v('abcde') })])).toBe('code takes 4 bytes at most.');
    expect(refused([update('t2', { at: v("2026-10-25 14:30:00') OR (1") })])).toContain(
      'at needs a date and time'
    );
    // The server casts a String to an enum by its label only: a number refuses here.
    expect(refused([update('t2', { status: v('1') })])).toBe(
      'status needs one of its labels: new, done.'
    );
    expect(refused([update('t2', { note: v('a\uD800') })])).toBe(
      'note has text that is not valid Unicode.'
    );
  });

  it('checks a time against its range in the read zone', () => {
    expect(refused([update('t2', { at: v('2026-03-29 02:30:00') })])).toBe(
      'at has a time that the clock change skips in Europe/Berlin.'
    );
  });
});

describe('buildClickhouseEditBatch: stages', () => {
  it('builds the check, the DELETE, one ALTER, one INSERT and the read after, in order', () => {
    const built = batch([
      insert('d1', { ...REQUIRED, note: v('n') }),
      update('t2', { qty: v('5'), note: v('x') }),
      del('t1'),
      update('t0', { note: v('was null') })
    ]);
    const cols = ATTRIBUTES.map((a) => `\`${a.name}\``).join(', ');
    const t = '`shop`.`order lines`';
    expect(built.stages.map((s) => s.kind)).toEqual([
      'check',
      'values',
      'baseline',
      'delete',
      'update',
      'insert',
      'confirm'
    ]);
    expect(built.changes.map((c) => [c.kind, c.target])).toEqual([
      ['delete', { rowToken: 't1' }],
      ['update', { rowToken: 't0' }],
      ['update', { rowToken: 't2' }],
      ['insert', { draftId: 'd1' }]
    ]);
    const [check, values, baseline, remove, alter, add, confirm] = built.stages;
    expect(check).toEqual({
      kind: 'check',
      sql: `SELECT ${cols} FROM ${t} WHERE (\`region\`, \`id\`) IN (('eu', 2), ('eu', 1), ('us', 1))`,
      changeIndexes: [0, 1, 2]
    });
    // The server's text of each new value: a bare literal is cast to its column's type, and a value
    // that is already a CAST stays one.
    expect(values?.sql).toStartWith(
      "SELECT CAST('was null' AS Nullable(String)) AS v0, CAST(5 AS Int64) AS v1, CAST('x' AS Nullable(String)) AS v2, CAST('eu' AS String) AS v3, "
    );
    expect(values?.sql).toContain(", CAST('1.00' AS Decimal(9, 2)) AS v7, ");
    expect(values?.types?.slice(0, 4)).toEqual([
      'Nullable(String)',
      'Int64',
      'Nullable(String)',
      'String'
    ]);
    expect(values?.changeIndexes).toEqual([1, 2, 3]);
    expect(built.changes.map((c) => c.probes.slice(0, 3))).toEqual([[], [0], [1, 2], [3, 4, 5]]);
    // The rows that hold the new row's key before the INSERT.
    expect(baseline).toEqual({
      kind: 'baseline',
      sql: `SELECT ${cols} FROM ${t} WHERE (\`region\`, \`id\`) IN (('eu', 100))`,
      changeIndexes: [3]
    });
    // The DELETE names the key and the old value of each cell it can.
    expect(remove?.changeIndexes).toEqual([0]);
    expect(remove?.sql).toStartWith(
      `DELETE FROM ${t} WHERE (\`region\` = 'eu' AND \`id\` = 2 AND toString(\`qty\`) = 'old qty' AND \`price\` = CAST('old price' AS Decimal(9, 2)) AND `
    );
    expect(remove?.sql).toContain("toString(`at`, 'Europe/Berlin') = 'old at'");
    expect(remove?.sql).toContain("toString(`part`) = 'old part'");
    // A cut cell has no guard.
    expect(remove?.sql).not.toContain('`note`');
    expect(remove?.sql).toEndWith("toString(`lcn`) = 'old lcn')");
    expect(alter?.sql).toBe(
      `ALTER TABLE ${t} UPDATE \`note\` = 'was null' WHERE \`region\` = 'eu' AND \`id\` = 1 AND isNull(\`note\`), ` +
        `UPDATE \`qty\` = 5, \`note\` = 'x' WHERE \`region\` = 'us' AND \`id\` = 1 AND toString(\`qty\`) = 'old qty' AND toString(\`note\`) = 'old note'`
    );
    expect(alter?.changeIndexes).toEqual([1, 2]);
    expect(add?.sql.startsWith(`INSERT INTO ${t} (\`region\`, \`id\`, \`qty\`, \`note\`, `)).toBe(
      true
    );
    // A column no new row names and that has a default is not in the list.
    expect(add?.sql).not.toContain('`made`');
    expect(add?.sql).toContain("VALUES ('eu', 100, 1, 'n', CAST('1.00' AS Decimal(9, 2)), ");
    expect(confirm?.sql).toBe(
      `SELECT ${cols} FROM ${t} WHERE (\`region\`, \`id\`) IN (('eu', 2), ('eu', 1), ('us', 1), ('eu', 100))`
    );
    expect(confirm?.changeIndexes).toEqual([0, 1, 2, 3]);
    expect(built.changes[3]?.key).toEqual(['eu', '100']);
    expect(built.changes[0]?.key).toEqual(['eu', '2']);
  });

  it('leaves out a stage with no change, and the check when only rows are added', () => {
    expect(batch([del('t2')]).stages.map((s) => s.kind)).toEqual(['check', 'delete', 'confirm']);
    expect(batch([insert('d1', REQUIRED)]).stages.map((s) => s.kind)).toEqual([
      'values',
      'baseline',
      'insert',
      'confirm'
    ]);
  });

  it('writes one key column as a plain IN list, and each deleted row as its own guarded match', () => {
    const one: ClickhouseEditBatchSource = {
      ...SOURCE,
      capture: {
        ...CAPTURE,
        keyColumns: [{ name: 'region', type: 'String', resultIndex: 0 }],
        rows: CAPTURE.rows.map((row) => ({ ...row, key: [row.key[0] as string] }))
      }
    };
    const built = batch([del('t2'), del('t3')], one);
    expect(built.stages[0]?.sql).toEndWith("WHERE `region` IN ('it\\'s', 'us')");
    const remove = built.stages.find((s) => s.kind === 'delete')?.sql ?? '';
    expect(remove).toStartWith(
      "DELETE FROM `shop`.`order lines` WHERE (`region` = 'it\\'s' AND toString(`id`) = '7' AND "
    );
    expect(remove).toContain(") OR (`region` = 'us' AND toString(`id`) = '1' AND ");
  });

  it('guards a time with no zone in the read zone, and leaves out a cut cell', () => {
    const built = batch([
      update('t0', { at: v('2026-10-25 15:00:00'), at_utc: v('2026-10-25 15:00:00') })
    ]);
    const alter = built.stages.find((s) => s.kind === 'update')?.sql ?? '';
    expect(alter).toContain(
      "toString(`at`, 'Europe/Berlin') = '2026-10-25 14:30:00' AND toString(`at_utc`) = 'old at_utc'"
    );
    const cut = batch([update('t1', { note: v('new'), qty: v('3') })]);
    expect(cut.changes[0]?.unguarded).toEqual(['note']);
    expect(cut.stages.find((s) => s.kind === 'update')?.sql).toBe(
      "ALTER TABLE `shop`.`order lines` UPDATE `qty` = 3, `note` = 'new' WHERE `region` = 'eu' AND `id` = 2 AND toString(`qty`) = 'old qty'"
    );
  });

  it('guards a Decimal as a value of its type: toString drops the zeros the read keeps', () => {
    const built = batch([update('t0', { price: v('9.9') })]);
    const alter = built.stages.find((s) => s.kind === 'update')?.sql ?? '';
    expect(alter).toContain("`price` = CAST('old price' AS Decimal(9, 2))");
    expect(alter).not.toContain('toString(`price`)');
  });

  it('guards a FixedString as a value of its type: toString drops the NULs the read keeps', () => {
    const padded: ClickhouseEditBatchSource = {
      ...SOURCE,
      capture: {
        ...CAPTURE,
        rows: CAPTURE.rows.map((row, i) =>
          i === 0
            ? { ...row, cells: row.cells.map((cell, at) => (at === 14 ? 'ab\0\0' : cell)) }
            : row
        )
      }
    };
    const built = batch([update('t0', { code: v('cd') })], padded);
    const alter = built.stages.find((s) => s.kind === 'update')?.sql ?? '';
    expect(alter).toContain("`code` = CAST('ab\\0\\0' AS FixedString(4))");
    expect(alter).not.toContain('toString(`code`)');
  });

  it('leaves out the guard of a time with no zone when the read zone is not known', () => {
    const noZone: ClickhouseEditBatchSource = {
      ...SOURCE,
      capture: { ...CAPTURE, timezone: null }
    };
    const built = batch([update('t0', { at: v('2026-10-25 15:00:00') })], noZone);
    expect(built.changes[0]?.unguarded).toEqual(['at']);
    expect(built.stages.find((s) => s.kind === 'update')?.sql).toBe(
      "ALTER TABLE `shop`.`order lines` UPDATE `at` = CAST('2026-10-25 15:00:00' AS DateTime) WHERE `region` = 'eu' AND `id` = 1"
    );
  });

  it('escapes a key text and a quoted name', () => {
    const built = batch([update('t3', { note: v('n') })]);
    expect(built.stages[0]?.sql).toEndWith("WHERE (`region`, `id`) IN (('it\\'s', 7))");
    const odd: ClickhouseEditBatchSource = {
      ...SOURCE,
      capture: { ...CAPTURE, database: 'a`b', table: 'c\\d' }
    };
    expect(batch([del('t2')], odd).stages[1]?.sql).toStartWith(
      'DELETE FROM `a\\`b`.`c\\\\d` WHERE'
    );
  });

  it('fills a column a new row does not name with DEFAULT or NULL, and writes DEFAULT', () => {
    const built = batch([
      insert('d1', { ...REQUIRED, made: DEFAULT }),
      insert('d2', { ...REQUIRED, id: v('101'), note: NULL })
    ]);
    const sql = built.stages.find((s) => s.kind === 'insert')?.sql ?? '';
    expect(sql).toContain('`note`');
    expect(sql).toContain('`made`');
    // d1 names no note (NULL: Nullable, no default); d2 names no made (DEFAULT: it has one).
    const rows = sql.slice(sql.indexOf('VALUES ') + 7);
    expect(rows.split('), (')).toHaveLength(2);
    expect(rows.startsWith("('eu', 100, 1, NULL, ")).toBe(true);
    expect(rows).toContain(', DEFAULT, 1, ');
    expect(rows).toContain("('eu', 101, 1, NULL, ");
  });

  it('gives a new row with a key left to the server no key and no read after', () => {
    const { region: _region, ...noRegion } = REQUIRED;
    const keyed: ClickhouseEditBatchSource = {
      ...SOURCE,
      capture: {
        ...CAPTURE,
        insert: {
          refusal: null,
          fields: FIELDS.map((f) =>
            f.name === 'region' ? { ...f, required: false, hasDefault: true } : f
          )
        }
      }
    };
    const built = batch([insert('d1', { ...noRegion, region: DEFAULT })], keyed);
    expect(built.changes[0]?.key).toBeNull();
    expect(built.stages.map((s) => s.kind)).toEqual(['values', 'insert']);
  });

  it('gives one preview a write stage, with no parameters', () => {
    const built = batch([
      update('t2', { qty: v('5') }),
      del('t1'),
      del('t0'),
      insert('d1', REQUIRED)
    ]);
    expect(
      built.previews.map((p) => [p.kind, p.changeIndex, p.changeIndexes, p.parameters, p.target])
    ).toEqual([
      ['delete', 0, [0, 1], [], { rowToken: 't0' }],
      ['update', 2, [2], [], { rowToken: 't2' }],
      ['insert', 3, [3], [], { draftId: 'd1' }]
    ]);
    expect(built.previews[1]?.sql).toBe(
      built.stages.find((s) => s.kind === 'update')?.sql as string
    );
    expect(built.previews[1]?.cells).toEqual([{ column: 'qty', value: v('5') }]);
  });
});

describe('buildClickhouseEditBatch: order and digest', () => {
  const changes: PgRowChange[] = [
    insert('d2', { ...REQUIRED, id: v('102') }),
    update('t2', { note: v('n'), qty: v('2') }),
    del('t3'),
    insert('d1', REQUIRED),
    update('t0', { price: v('3.00') }),
    del('t1')
  ];

  it('gives the same stages and digest for every order of the same changes', () => {
    const first = batch(changes);
    for (let seed = 1; seed <= 12; seed++) {
      const shuffled = [...changes].sort(
        (a, b) => ((JSON.stringify(a).length * seed) % 7) - ((JSON.stringify(b).length * seed) % 7)
      );
      const again = batch(shuffled.reverse());
      expect(again.stages).toEqual(first.stages);
      expect(again.digest).toBe(first.digest);
    }
    expect(first.changes.map((c) => c.target)).toEqual([
      { rowToken: 't1' },
      { rowToken: 't3' },
      { rowToken: 't0' },
      { rowToken: 't2' },
      { draftId: 'd1' },
      { draftId: 'd2' }
    ]);
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes the digest with a value, the snapshot or the fingerprint', () => {
    const first = batch(changes).digest;
    expect(
      batch([...changes.slice(1), insert('d2', { ...REQUIRED, id: v('103') })]).digest
    ).not.toBe(first);
    expect(batch(changes, { ...SOURCE, snapshotId: 'other' }).digest).not.toBe(first);
    expect(
      batch(changes, { ...SOURCE, capture: { ...CAPTURE, fingerprint: 'e'.repeat(64) } }).digest
    ).not.toBe(first);
  });
});

describe('buildClickhouseEditBatch: limits', () => {
  it('refuses more than 50 changes, and takes 50', () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => insert(`d${i}`, { ...REQUIRED, id: v(String(i)) }));
    expect(CH_MUTATION_LIMITS.changes).toBe(50);
    expect(batch(many(50)).changes).toHaveLength(50);
    expect(refused(many(51))).toBe('A batch holds at most 50 changes; this one has 51.');
  });

  it('refuses a value over 1 MiB, and takes one of 1 MiB', () => {
    expect(batch([update('t2', { note: v('x'.repeat(1024 * 1024)) })]).bytes).toBe(1024 * 1024);
    expect(refused([update('t2', { note: v('x'.repeat(1024 * 1024 + 1)) })])).toBe(
      'A value of note is over 1 MiB.'
    );
    // The size is in UTF-8 bytes, not in characters.
    expect(refused([update('t2', { note: v('é'.repeat(512 * 1024 + 1)) })])).toBe(
      'A value of note is over 1 MiB.'
    );
  });

  it('refuses a batch over 4 MiB together', () => {
    const big = v('x'.repeat(1024 * 1024));
    const four = ['t0', 't1', 't2', 't3'].map((t) => update(t, { note: big }));
    expect(batch(four).bytes).toBe(4 * 1024 * 1024);
    expect(refused([...four, insert('d1', { ...REQUIRED, note: v('y') })])).toBe(
      'The changes are over 4 MiB together.'
    );
  });
});

describe('buildClickhouseEditBatch: refusals', () => {
  it('uses the error PostgreSQL uses, with its code', () => {
    try {
      batch([]);
      throw new Error('not refused');
    } catch (error) {
      expect(error).toBeInstanceOf(PgEditInputError);
      expect((error as PgEditInputError).code).toBe('EDIT_INPUT_INVALID');
    }
  });

  it('refuses another snapshot, no change, and an unknown token', () => {
    expect(refused([del('t2')], 'other')).toBe(
      'The changes belong to another result. Run the query again to edit.'
    );
    expect(refused([])).toBe('There is no change to apply.');
    expect(refused([del('nope')])).toBe(
      'A changed row is not in this result. Run the query again to edit.'
    );
  });

  it('refuses two changes of one row', () => {
    expect(refused([update('t2', { qty: v('1') }), update('t2', { note: v('n') })])).toBe(
      'A row has two changes.'
    );
    expect(refused([update('t2', { qty: v('1') }), del('t2')])).toBe('A row has two changes.');
    expect(refused([insert('d1', REQUIRED), insert('d1', REQUIRED)])).toBe(
      'A new row comes two times.'
    );
  });

  it('refuses a change of a key column, a partition column and an unknown column', () => {
    expect(refused([update('t2', { id: v('5') })])).toBe(
      'id: A primary key value cannot be changed here.'
    );
    expect(refused([update('t2', { part: v('2') })])).toBe(
      'part: A partition key value cannot be changed here.'
    );
    expect(refused([{ kind: 'update', rowToken: 't2', values: { c99: v('1') } }])).toBe(
      'A change names a column the result does not have.'
    );
    expect(refused([update('t2', {})])).toBe('An update changes no column.');
  });

  it('refuses a key column even when the capture marks it editable', () => {
    const loose: ClickhouseEditBatchSource = {
      ...SOURCE,
      capture: {
        ...CAPTURE,
        columns: EDIT_COLUMNS.map((c) => ({ ...c, refusal: null }))
      }
    };
    expect(() => batch([update('t2', { region: v('x') })], loose)).toThrow(
      'region: A primary key value cannot be changed here.'
    );
  });

  it('refuses a row the capture made read-only', () => {
    expect(refused([update('t4', { qty: v('1') })])).toBe(
      'Another row has the same key, so this row cannot be found again.'
    );
    expect(refused([del('t4')])).toBe(
      'Another row has the same key, so this row cannot be found again.'
    );
  });

  it('refuses NULL for a column that is not Nullable', () => {
    expect(refused([update('t2', { qty: NULL })])).toBe(
      'qty is not Nullable, so it cannot be NULL.'
    );
    expect(refused([insert('d1', { ...REQUIRED, tag: NULL })])).toBe(
      'tag is not Nullable, so it cannot be NULL.'
    );
    expect(setOf('note', NULL)).toContain('UPDATE `note` = NULL WHERE');
    expect(setOf('lcn', NULL)).toContain('UPDATE `lcn` = NULL WHERE');
  });

  it('takes DEFAULT only in a new row, for a column with a default', () => {
    expect(refused([update('t2', { made: DEFAULT })])).toBe(
      'made: DEFAULT works only in a new row.'
    );
    expect(refused([insert('d1', { ...REQUIRED, qty: DEFAULT })])).toBe(
      'qty has no default; it needs a value.'
    );
    const withDefault = batch([insert('d1', { ...REQUIRED, made: DEFAULT })]);
    expect(withDefault.stages.find((s) => s.kind === 'insert')?.sql).toContain('DEFAULT');
    // DEFAULT has no text, so the values read leaves it out.
    expect(withDefault.stages.find((s) => s.kind === 'values')?.sql).not.toContain('DEFAULT');
  });

  it('refuses a new row that leaves out a required column or names an unknown field', () => {
    const { qty: _qty, ...noQty } = REQUIRED;
    expect(refused([insert('d1', noQty)])).toBe('qty needs a value in a new row.');
    expect(refused([{ kind: 'insert', draftId: 'd1', values: { a99: v('1') } }])).toBe(
      'A new row names a column the table does not take.'
    );
  });

  it('refuses a delete or an insert the capture does not allow', () => {
    const closed: ClickhouseEditBatchSource = {
      ...SOURCE,
      capture: {
        ...CAPTURE,
        canDelete: false,
        insert: { fields: FIELDS, refusal: 'required-column' }
      }
    };
    expect(() => batch([del('t2')], closed)).toThrow('The login may not delete rows here.');
    expect(() => batch([insert('d1', REQUIRED)], closed)).toThrow(
      'This table does not take new rows here.'
    );
  });

  it('refuses a new row that sets no column', () => {
    const open: ClickhouseEditBatchSource = {
      ...SOURCE,
      capture: {
        ...CAPTURE,
        insert: { refusal: null, fields: FIELDS.map((f) => ({ ...f, required: false })) }
      }
    };
    expect(() => batch([insert('d1', {})], open)).toThrow('A new row sets no column.');
  });
});

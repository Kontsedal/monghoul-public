import { describe, expect, it } from 'bun:test';
import type { PgMutationInput, PgRowChange } from '@shared/providers/postgresql/postgresqlEdit';
import {
  type EditCapture,
  hasEditCodec,
  hasKeyCodec
} from '@sidecar/providers/postgresql/writes/postgresqlEditCapture';
import {
  buildEditBatch,
  codecRefusal,
  type EditBatchSource,
  EditInputError
} from '@sidecar/providers/postgresql/writes/postgresqlEditStatements';

/**
 * The statements of a batch of grid changes: the canonical order and digest, the parameterized SQL
 * with its casts and the row's version in the predicate, and every refusal before a statement
 * exists.
 */

const attr = (attnum: number, name: string, type: string, typeOid: number, typcategory = 'S') => ({
  attnum,
  name,
  type,
  keyType: type,
  typeOid,
  typtype: 'b',
  typcategory,
  typnamespace: 11
});

const CAPTURE: EditCapture = {
  relation: { oid: '16400', schema: 'Sales', name: 'order lines' },
  fingerprint: 'f'.repeat(64),
  keyAttnums: [2, 1],
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'Region', attnum: 2, type: 'text', refusal: 'key' },
    { columnId: 'c2', name: 'qty', attnum: 3, type: 'bigint', refusal: null },
    { columnId: 'c3', name: 'note', attnum: 4, type: 'text', refusal: null },
    { columnId: 'c4', name: 'doc', attnum: 5, type: 'jsonb', refusal: null },
    {
      columnId: 'c5',
      name: 'made',
      attnum: 6,
      type: 'timestamp with time zone',
      refusal: 'generated'
    }
  ],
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
        name: 'Region',
        attnum: 2,
        type: 'text',
        required: true,
        hasDefault: false,
        columnId: 'c1'
      },
      {
        fieldId: 'a3',
        name: 'qty',
        attnum: 3,
        type: 'bigint',
        required: false,
        hasDefault: true,
        columnId: 'c2'
      },
      {
        fieldId: 'a4',
        name: 'note',
        attnum: 4,
        type: 'text',
        required: false,
        hasDefault: false,
        columnId: 'c3'
      },
      {
        fieldId: 'a7',
        name: 'raw',
        attnum: 7,
        type: 'bytea',
        required: false,
        hasDefault: false,
        columnId: null
      }
    ],
    refusal: null
  },
  canDelete: true,
  rows: [
    { key: ['eu', '1'], tableoid: '16400', xmin: '700', ctid: '(0,1)' },
    { key: ['eu', '2'], tableoid: '16400', xmin: '701', ctid: '(0,2)' },
    { key: ['us', '1'], tableoid: '16400', xmin: '702', ctid: '(0,3)' }
  ],
  attributes: [
    attr(1, 'id', 'integer', 23, 'N'),
    attr(2, 'Region', 'text', 25),
    attr(3, 'qty', 'bigint', 20, 'N'),
    attr(4, 'note', 'text', 25),
    attr(5, 'doc', 'jsonb', 3802, 'U'),
    attr(6, 'made', 'timestamp with time zone', 1184, 'D'),
    attr(7, 'raw', 'bytea', 17, 'U')
  ]
};

const SOURCE: EditBatchSource = {
  snapshotId: 'snap',
  capture: CAPTURE,
  rowOf: new Map([
    ['t0', 0],
    ['t1', 1],
    ['t2', 2]
  ])
};

const batch = (changes: PgRowChange[], source: EditBatchSource = SOURCE) =>
  buildEditBatch(source, { snapshotId: source.snapshotId, changes });

const refused = (changes: PgRowChange[], input?: Partial<PgMutationInput>) => {
  try {
    buildEditBatch(SOURCE, { snapshotId: 'snap', changes, ...input });
  } catch (error) {
    if (error instanceof EditInputError) return error.message;
    throw error;
  }
  throw new Error('not refused');
};

const v = (text: string) => ({ kind: 'value' as const, text });

describe('buildEditBatch: the statements', () => {
  it('an update binds each value with its cast, and names the key and the row version', () => {
    const { statements } = batch([
      {
        kind: 'update',
        rowToken: 't1',
        values: {
          c4: v('{"a": 12345678901234567890}'),
          c2: v('9007199254740993'),
          c3: { kind: 'null' }
        }
      }
    ]);
    expect(statements).toHaveLength(1);
    const [update] = statements;
    expect(update!.text).toBe(
      'UPDATE ONLY "Sales"."order lines" SET "qty" = $1::bigint, "note" = $2::text, "doc" = $3::jsonb ' +
        'WHERE "Region" OPERATOR(pg_catalog.=) $4::text AND "id" OPERATOR(pg_catalog.=) $5::integer ' +
        'AND tableoid OPERATOR(pg_catalog.=) $6::pg_catalog.oid AND xmin OPERATOR(pg_catalog.=) $7::pg_catalog.xid ' +
        'AND ctid OPERATOR(pg_catalog.=) $8::pg_catalog.tid RETURNING "id", "Region", "qty", "note", "doc", "made"'
    );
    expect(update!.values).toEqual([
      '9007199254740993',
      null,
      '{"a": 12345678901234567890}',
      'eu',
      '2',
      '16400',
      '701',
      '(0,2)'
    ]);
    // The review gets the values, never the row's version.
    expect(update!.preview.parameters.slice(5)).toEqual([
      { index: 6, type: 'pg_catalog.oid', text: null, version: true },
      { index: 7, type: 'pg_catalog.xid', text: null, version: true },
      { index: 8, type: 'pg_catalog.tid', text: null, version: true }
    ]);
    expect(JSON.stringify(update!.preview)).not.toContain('701');
    expect(update!.preview.target).toEqual({ rowToken: 't1' });
    expect(update!.preview.cells.map((cell) => cell.column)).toEqual(['qty', 'note', 'doc']);
  });

  it('a key compares as its full type, a value binds as text', () => {
    // A char(5) key: the value cast is `text`, but the key keeps its own type, so 'eu   ' matches.
    const attributes = CAPTURE.attributes.map((a) =>
      a.name === 'Region' ? { ...a, type: 'text', keyType: 'character(5)' } : a
    );
    const source = { ...SOURCE, capture: { ...CAPTURE, attributes } };
    const [update] = batch(
      [{ kind: 'update', rowToken: 't1', values: { c3: v('x') } }],
      source
    ).statements;
    expect(update!.text).toContain('"note" = $1::text');
    expect(update!.text).toContain('"Region" OPERATOR(pg_catalog.=) $2::character(5)');
  });

  it('DEFAULT is a keyword; a delete; an insert, and an insert of defaults only', () => {
    const { statements } = batch([
      { kind: 'update', rowToken: 't0', values: { c2: { kind: 'default' } } },
      { kind: 'delete', rowToken: 't2' },
      { kind: 'insert', draftId: 'n1', values: { a1: v('9'), a2: v("it's"), a7: v('\\x0a1b') } }
    ]);
    expect(statements.map((s) => s.kind)).toEqual(['delete', 'update', 'insert']);
    expect(statements[0]!.text).toStartWith(
      'DELETE FROM ONLY "Sales"."order lines" WHERE "Region"'
    );
    expect(statements[1]!.text).toStartWith(
      'UPDATE ONLY "Sales"."order lines" SET "qty" = DEFAULT WHERE'
    );
    expect(statements[2]!.text).toBe(
      'INSERT INTO "Sales"."order lines" ("id", "Region", "raw") VALUES ($1::integer, $2::text, $3::bytea) RETURNING "id", "Region", "qty", "note", "doc", "made"'
    );
    expect(statements[2]!.values).toEqual(['9', "it's", '\\x0a1b']);
    const onlyDefaults: EditBatchSource = {
      ...SOURCE,
      capture: {
        ...CAPTURE,
        insert: { fields: CAPTURE.insert.fields.filter((f) => !f.required), refusal: null }
      }
    };
    expect(
      batch([{ kind: 'insert', draftId: 'n', values: {} }], onlyDefaults).statements[0]!.text
    ).toBe(
      'INSERT INTO "Sales"."order lines" DEFAULT VALUES RETURNING "id", "Region", "qty", "note", "doc", "made"'
    );
  });
});

describe('buildEditBatch: names that hold SQL', () => {
  it('a table and a column named a"b; DROP TABLE t; -- are quoted, and the value is bound', () => {
    const name = 'a"b; DROP TABLE t; --';
    const quoted = '"a""b; DROP TABLE t; --"';
    const capture: EditCapture = {
      ...CAPTURE,
      relation: { oid: '16401', schema: name, name },
      keyAttnums: [1],
      columns: [
        { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
        { columnId: 'c1', name, attnum: 2, type: 'text', refusal: null }
      ],
      insert: {
        fields: [
          {
            fieldId: 'a2',
            name,
            attnum: 2,
            type: 'text',
            required: false,
            hasDefault: false,
            columnId: 'c1'
          }
        ],
        refusal: null
      },
      rows: [{ key: ['1'], tableoid: '16401', xmin: '9', ctid: '(0,1)' }],
      attributes: [attr(1, 'id', 'integer', 23, 'N'), attr(2, name, 'text', 25)]
    };
    const source: EditBatchSource = { snapshotId: 'snap', capture, rowOf: new Map([['t0', 0]]) };
    const { statements } = batch(
      [
        { kind: 'update', rowToken: 't0', values: { c1: v("x'); DROP TABLE t; --") } },
        { kind: 'insert', draftId: 'n', values: { a2: v('y') } }
      ],
      source
    );
    expect(statements[0]!.text).toBe(
      `UPDATE ONLY ${quoted}.${quoted} SET ${quoted} = $1::text WHERE "id" OPERATOR(pg_catalog.=) $2::integer ` +
        'AND tableoid OPERATOR(pg_catalog.=) $3::pg_catalog.oid AND xmin OPERATOR(pg_catalog.=) $4::pg_catalog.xid ' +
        `AND ctid OPERATOR(pg_catalog.=) $5::pg_catalog.tid RETURNING "id", ${quoted}`
    );
    expect(statements[0]!.values[0]).toBe("x'); DROP TABLE t; --");
    expect(statements[1]!.text).toBe(
      `INSERT INTO ${quoted}.${quoted} (${quoted}) VALUES ($1::text) RETURNING "id", ${quoted}`
    );
    // No statement holds the name or the value outside a quoted identifier or a parameter.
    for (const statement of statements) {
      expect(statement.text.replaceAll(quoted, '')).not.toContain('DROP');
    }
  });
});

describe('buildEditBatch: the canonical order and digest', () => {
  it('other token strings for the same rows give the same order and digest', () => {
    const renamed: EditBatchSource = {
      ...SOURCE,
      rowOf: new Map([
        ['x9', 0],
        ['a1', 1],
        ['m5', 2]
      ])
    };
    const first = batch([
      { kind: 'update', rowToken: 't2', values: { c3: v('z') } },
      { kind: 'delete', rowToken: 't1' },
      { kind: 'update', rowToken: 't0', values: { c3: v('y') } }
    ]);
    const second = batch(
      [
        { kind: 'update', rowToken: 'm5', values: { c3: v('z') } },
        { kind: 'delete', rowToken: 'a1' },
        { kind: 'update', rowToken: 'x9', values: { c3: v('y') } }
      ],
      renamed
    );
    expect(second.digest).toBe(first.digest);
    expect(second.statements.map((s) => [s.changeIndex, s.kind, s.text])).toEqual(
      first.statements.map((s) => [s.changeIndex, s.kind, s.text])
    );
  });

  it('shuffled input gives the same statements, indices and digest', () => {
    const changes: PgRowChange[] = [
      { kind: 'insert', draftId: 'b', values: { a1: v('8'), a2: v('x') } },
      { kind: 'update', rowToken: 't2', values: { c3: v('z'), c2: v('3') } },
      { kind: 'delete', rowToken: 't1' },
      { kind: 'insert', draftId: 'a', values: { a2: v('y'), a1: v('7') } },
      { kind: 'update', rowToken: 't0', values: { c3: v('y') } }
    ];
    const first = batch(changes);
    for (let round = 0; round < 20; round++) {
      const shuffled = [...changes].sort(() => Math.random() - 0.5);
      const again = batch(shuffled);
      expect(again.digest).toBe(first.digest);
      expect(again.statements.map((s) => s.text)).toEqual(first.statements.map((s) => s.text));
    }
    expect(first.statements.map((s) => [s.changeIndex, s.kind])).toEqual([
      [0, 'delete'],
      [1, 'update'],
      [2, 'update'],
      [3, 'insert'],
      [4, 'insert']
    ]);
    // Updates by key encoding: ["eu","1"] before ["us","1"]; inserts by draft ID bytes.
    expect(first.statements[1]!.preview.target).toEqual({ rowToken: 't0' });
    expect(first.statements[3]!.preview.target).toEqual({ draftId: 'a' });
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/);
    // Another value is another digest.
    expect(batch([{ kind: 'update', rowToken: 't0', values: { c3: v('w') } }]).digest).not.toBe(
      batch([{ kind: 'update', rowToken: 't0', values: { c3: v('y') } }]).digest
    );
  });
});

describe('buildEditBatch refuses before any statement', () => {
  it('a forged token, column, field or result', () => {
    expect(refused([{ kind: 'delete', rowToken: 'forged' }])).toMatch(/not in this result/);
    expect(refused([{ kind: 'update', rowToken: 't0', values: { c9: v('1') } }])).toMatch(
      /does not have/
    );
    expect(refused([{ kind: 'update', rowToken: 't0', values: { c0: v('5') } }])).toMatch(
      /cannot be changed here \(key\)/
    );
    expect(refused([{ kind: 'update', rowToken: 't0', values: { c5: v('now') } }])).toMatch(
      /generated/
    );
    expect(
      refused([{ kind: 'insert', draftId: 'n', values: { a1: v('1'), a2: v('x'), a6: v('x') } }])
    ).toMatch(/does not take/);
    expect(refused([{ kind: 'delete', rowToken: 't0' }], { snapshotId: 'other' })).toMatch(
      /another result/
    );
    expect(refused([])).toMatch(/no change/);
    expect(refused([{ kind: 'update', rowToken: 't0', values: {} }])).toMatch(/changes no column/);
  });

  it('two changes of one row, a new row two times', () => {
    expect(
      refused([
        { kind: 'update', rowToken: 't0', values: { c3: v('a') } },
        { kind: 'delete', rowToken: 't0' }
      ])
    ).toMatch(/two changes/);
    expect(
      refused([
        { kind: 'insert', draftId: 'n', values: { a1: v('1'), a2: v('x') } },
        { kind: 'insert', draftId: 'n', values: { a1: v('2'), a2: v('y') } }
      ])
    ).toMatch(/two times/);
  });

  it('a value its codec refuses, and a required field with no value', () => {
    expect(refused([{ kind: 'update', rowToken: 't0', values: { c2: v('1e3') } }])).toMatch(
      /whole number/
    );
    expect(refused([{ kind: 'update', rowToken: 't0', values: { c4: v('{bad') } }])).toMatch(
      /valid JSON/
    );
    expect(
      refused([{ kind: 'insert', draftId: 'n', values: { a1: v('1'), a2: v('x'), a7: v('0a') } }])
    ).toMatch(/hex bytes/);
    expect(refused([{ kind: 'insert', draftId: 'n', values: { a1: v('1') } }])).toMatch(
      /Region needs a value/
    );
    expect(
      refused([{ kind: 'insert', draftId: 'n', values: { a1: v('1'), a2: { kind: 'null' } } }])
    ).toMatch(/Region needs a value/);
    expect(
      refused([{ kind: 'insert', draftId: 'n', values: { a1: { kind: 'default' }, a2: v('x') } }])
    ).toMatch(/no default/);
  });

  it('the limits: 100 changes, 1 MiB a value, 4 MiB a batch', () => {
    const many = Array.from({ length: 101 }, (_, i) => ({
      kind: 'insert' as const,
      draftId: `n${i}`,
      values: { a1: v(String(i)), a2: v('x') }
    }));
    expect(refused(many)).toMatch(/at most 100 changes/);
    expect(
      refused([{ kind: 'update', rowToken: 't0', values: { c3: v('x'.repeat(1024 * 1024 + 1)) } }])
    ).toMatch(/over 1 MiB/);
    const big = 'y'.repeat(1000 * 1024);
    expect(
      refused(
        Array.from({ length: 5 }, (_, i) => ({
          kind: 'insert' as const,
          draftId: `b${i}`,
          values: { a1: v(String(i)), a2: v(big) }
        }))
      )
    ).toMatch(/over 4 MiB/);
  });

  it('a delete or an insert the login may not do', () => {
    const noDelete: EditBatchSource = { ...SOURCE, capture: { ...CAPTURE, canDelete: false } };
    expect(() => batch([{ kind: 'delete', rowToken: 't0' }], noDelete)).toThrow(/may not delete/);
    const noInsert: EditBatchSource = {
      ...SOURCE,
      capture: { ...CAPTURE, insert: { ...CAPTURE.insert, refusal: 'required-column' } }
    };
    expect(() =>
      batch([{ kind: 'insert', draftId: 'n', values: { a1: v('1'), a2: v('x') } }], noInsert)
    ).toThrow(/does not take new rows/);
  });
});

describe('codecRefusal', () => {
  const of = (typeOid: number, text: string, typtype = 'b', typcategory = 'U') =>
    codecRefusal(
      attr(1, 'c', 't', typeOid, typcategory) && {
        ...attr(1, 'c', 't', typeOid, typcategory),
        typtype
      },
      text
    );
  it('takes the exact forms and refuses the rest', () => {
    for (const ok of ['t', 'FALSE', 'yes', '0']) expect(of(16, ok)).toBeNull();
    expect(of(16, 'maybe')).not.toBeNull();
    for (const ok of ['-12', '+7', '9223372036854775807']) expect(of(20, ok)).toBeNull();
    for (const bad of ['1.5', '1e3', '', 'x']) expect(of(23, bad)).not.toBeNull();
    for (const ok of ['1.50', '.5', '-2e-3', 'NaN']) expect(of(1700, ok)).toBeNull();
    for (const ok of ['Infinity', '-infinity', 'NaN']) expect(of(1700, ok)).toBeNull();
    expect(of(1700, 'inf')).not.toBeNull();
    for (const ok of ['Infinity', '-inf', '3.25']) expect(of(701, ok)).toBeNull();
    expect(of(2950, 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11')).toBeNull();
    expect(of(2950, 'not-a-uuid')).not.toBeNull();
    expect(of(3802, '[1, {"a": null}]')).toBeNull();
    expect(of(17, '\\x')).toBeNull();
    expect(of(17, '\\x0g')).not.toBeNull();
    expect(of(1184, '2026-10-23 10:00+00')).toBeNull();
    expect(of(1184, '  ')).not.toBeNull();
    expect(of(25, '', 'b', 'S')).toBeNull();
    expect(of(50000, 'calm', 'e')).toBeNull();
    expect(of(50000, '', 'e')).not.toBeNull();
    expect(of(869, '10.0.0.1')).toMatch(/cannot be edited/);
  });
});

describe('hasEditCodec', () => {
  it('takes a built-in string type and an enum, never an extension string type', () => {
    expect(hasEditCodec(25, 'b', 'S', 11)).toBe(true);
    expect(hasEditCodec(90001, 'b', 'S', 11)).toBe(true);
    expect(hasEditCodec(90002, 'e', 'E', 2200)).toBe(true);
    // An extension's string type, such as citext, lives outside pg_catalog.
    expect(hasEditCodec(90003, 'b', 'S', 2200)).toBe(false);
  });

  it('edits an array, a domain, a range and a composite as text, but keys none of them', () => {
    // text[] (category A), a domain, a range, a multirange, a composite.
    for (const [oid, typtype, category] of [
      [1009, 'b', 'A'],
      [90010, 'd', 'S'],
      [3904, 'r', 'R'],
      [4451, 'm', 'R'],
      [90011, 'c', 'C']
    ] as const) {
      expect(hasEditCodec(oid, typtype, category, 2200), `${oid}`).toBe(true);
      expect(hasKeyCodec(oid, typtype, category, 2200), `${oid}`).toBe(false);
    }
    // An extension's base type stays refused.
    expect(hasEditCodec(90012, 'b', 'U', 2200)).toBe(false);
  });
});

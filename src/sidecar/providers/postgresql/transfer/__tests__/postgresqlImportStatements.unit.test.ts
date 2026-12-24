import { describe, expect, it } from 'bun:test';
import { importBatchRows } from '@shared/providers/sql/sqlTableImport';
import {
  emptyImportStatement,
  importCodecRefusal,
  importColumnsOf,
  importParameters,
  importStatement,
  type PgImportAttribute,
  type PgImportEngine,
  reviewStatementOf
} from '@sidecar/providers/postgresql/transfer/postgresqlImportStatements';

/**
 * The statements of an Import into Table batch: one INSERT with a cast parameter per value, an
 * upsert's conflict clause, the review's NULLs and TRUNCATE, quoted hostile names, the codec's
 * refusals and the types it leaves to the server, a value over 1 MiB, JSON text for a json column
 * only, and an upsert's repeated key named with its earlier row.
 */

const attribute = (
  attnum: number,
  name: string,
  type: string,
  typeOid: number,
  over: Partial<PgImportAttribute> = {}
): PgImportAttribute => ({
  attnum,
  name,
  type,
  keyType: type,
  displayType: type,
  typeOid,
  typtype: 'b',
  typcategory: 'N',
  typnamespace: 11,
  notNull: false,
  hasDefault: false,
  identity: '',
  generated: '',
  canInsert: true,
  ...over
});

const ENGINE: PgImportEngine = {
  relationOid: '16384',
  schema: 'sales',
  name: 'or"ders',
  relkind: 'r',
  attributes: [
    attribute(1, 'id', 'integer', 23, { notNull: true }),
    attribute(2, 'note', 'text', 25, { typcategory: 'S' }),
    attribute(3, 'doc', 'jsonb', 3802, { typcategory: 'U' }),
    attribute(4, 'total', 'numeric', 1700, { generated: 's' }),
    attribute(5, 'seq', 'bigint', 20, { identity: 'a' }),
    attribute(6, 'n', 'bigint', 20, { identity: 'd' }),
    attribute(7, 'shape', 'point', 600, { typcategory: 'G' }),
    attribute(8, 'kept', 'text', 25, { typcategory: 'S', canInsert: false })
  ],
  key: ['id'],
  fingerprint: 'fp'
};

describe('importStatement', () => {
  it('casts each value to its column type and quotes every name', () => {
    expect(importStatement(ENGINE, ['id', 'note'], 2, 'insert')).toBe(
      'INSERT INTO "sales"."or""ders" ("id", "note") VALUES ($1::integer, $2::text), ($3::integer, $4::text)'
    );
  });

  it('upserts on the primary key, or does nothing when only key columns are mapped', () => {
    expect(importStatement(ENGINE, ['id', 'note', 'doc'], 1, 'upsert')).toBe(
      'INSERT INTO "sales"."or""ders" ("id", "note", "doc") VALUES ($1::integer, $2::text, $3::jsonb)' +
        ' ON CONFLICT ("id") DO UPDATE SET "note" = EXCLUDED."note", "doc" = EXCLUDED."doc"'
    );
    expect(importStatement(ENGINE, ['id'], 1, 'upsert')).toBe(
      'INSERT INTO "sales"."or""ders" ("id") VALUES ($1::integer) ON CONFLICT ("id") DO NOTHING'
    );
  });

  it('the INSERT of no row has the casts and the conflict clause, for a statement trigger', () => {
    expect(emptyImportStatement(ENGINE, ['id', 'note'], 'upsert')).toBe(
      'INSERT INTO "sales"."or""ders" ("id", "note") SELECT NULL::integer, NULL::text WHERE false' +
        ' ON CONFLICT ("id") DO UPDATE SET "note" = EXCLUDED."note"'
    );
  });

  it("the review's statement: NULLs for insert and upsert, TRUNCATE for clear then insert", () => {
    expect(reviewStatementOf(ENGINE, ['id', 'note'], 'insert')).toBe(
      'INSERT INTO "sales"."or""ders" ("id", "note") VALUES (NULL, NULL)'
    );
    // A table's own rows only, never an inheritance child's; a partitioned
    // table clears its partitions, which hold its rows.
    expect(reviewStatementOf(ENGINE, ['id', 'note'], 'drop-insert')).toBe(
      'TRUNCATE TABLE ONLY "sales"."or""ders"'
    );
    expect(reviewStatementOf({ ...ENGINE, relkind: 'p' }, ['id'], 'drop-insert')).toBe(
      'TRUNCATE TABLE "sales"."or""ders"'
    );
  });
});

describe('the cast and the shown type', () => {
  it('casts as the catalog says, and shows the full type', () => {
    const engine: PgImportEngine = {
      ...ENGINE,
      attributes: [
        attribute(1, 'code', 'text', 1043, {
          typcategory: 'S',
          displayType: 'character varying(5)'
        })
      ]
    };
    // The cast is the catalog's `cast_type` (`text` for a string type); the assignment to the
    // column then checks the length and refuses a long value.
    expect(importStatement(engine, ['code'], 1, 'insert')).toBe(
      'INSERT INTO "sales"."or""ders" ("code") VALUES ($1::text)'
    );
    expect(importColumnsOf(engine)[0]?.type).toBe('character varying(5)');
  });

  it('holds JSON text to the 1 MiB cell limit too', () => {
    const big = { json: `"${'x'.repeat(1024 * 1024)}"` };
    expect(importParameters(ENGINE, ['id', 'doc'], [['1', big]], 'insert')).toEqual({
      ok: false,
      rowIndex: 0,
      message: 'doc has a value over 1 MiB.'
    });
  });
});

describe('importColumnsOf', () => {
  it('refuses a generated column, an identity ALWAYS and a column with no INSERT privilege', () => {
    const columns = importColumnsOf(ENGINE);
    const of = (name: string) => columns.find((column) => column.name === name);
    expect(of('id')).toMatchObject({ nullable: false, inKey: true, refusal: null });
    expect(of('total')?.refusal).toBe('total is a generated column.');
    expect(of('seq')?.refusal).toBe('seq is GENERATED ALWAYS AS IDENTITY.');
    // An identity BY DEFAULT may stay out of the map.
    expect(of('n')).toMatchObject({ hasDefault: true, refusal: null });
    expect(of('kept')?.refusal).toBe('You have no INSERT privilege on kept.');
  });
});

describe('importParameters', () => {
  it('a JSON file’s string is a JSON string for a json column and text for another', () => {
    expect(
      importParameters(
        ENGINE,
        ['id', 'note', 'doc'],
        [[{ jsonString: '1' }, { jsonString: 'a "b"' }, { jsonString: 'a "b"' }]],
        'insert'
      )
    ).toEqual({ ok: true, values: ['1', 'a "b"', '"a \\"b\\""'] });
  });

  it('flattens the rows; JSON text goes to a json column only; a type the grid does not edit is the server’s', () => {
    expect(
      importParameters(
        ENGINE,
        ['id', 'doc', 'shape'],
        [['1', { json: '{"a":1}' }, '(1,2)']],
        'insert'
      )
    ).toEqual({ ok: true, values: ['1', '{"a":1}', '(1,2)'] });
    expect(
      importParameters(
        ENGINE,
        ['id', 'note'],
        [
          ['1', 'a'],
          ['2', { json: '[1]' }]
        ],
        'insert'
      )
    ).toEqual({
      ok: false,
      rowIndex: 1,
      message: 'note needs one value, not an object or a list.'
    });
    expect(importParameters(ENGINE, ['id'], [['1'], ['x']], 'insert')).toEqual({
      ok: false,
      rowIndex: 1,
      message: 'id needs a whole number.'
    });
    expect(importParameters(ENGINE, ['note'], [['x'.repeat(1024 * 1024 + 1)]], 'insert')).toEqual({
      ok: false,
      rowIndex: 0,
      message: 'note has a value over 1 MiB.'
    });
  });

  it('names an upsert key that repeats an earlier row of the batch', () => {
    expect(
      importParameters(
        ENGINE,
        ['id', 'note'],
        [
          ['1', 'a'],
          ['2', 'b'],
          ['1', 'c']
        ],
        'upsert'
      )
    ).toEqual({
      ok: false,
      rowIndex: 2,
      message: 'Its key repeats an earlier row.',
      repeats: 0
    });
    // An insert leaves a repeated key to the server's unique index.
    expect(importParameters(ENGINE, ['id'], [['1'], ['1']], 'insert').ok).toBe(true);
  });

  it('the codec refuses a bad value and leaves the types it does not know to the server', () => {
    expect(importCodecRefusal(ENGINE.attributes[0] as PgImportAttribute, 'abc')).toBe(
      'id needs a whole number.'
    );
    expect(importCodecRefusal(ENGINE.attributes[6] as PgImportAttribute, 'anything')).toBeNull();
  });
});

describe('importBatchRows', () => {
  it('is 500 rows, fewer for a wide table, so the parameters stay under the limit', () => {
    expect(importBatchRows(1)).toBe(500);
    expect(importBatchRows(120)).toBe(500);
    expect(importBatchRows(200)).toBe(300);
    expect(importBatchRows(4096)).toBe(14);
    expect(importBatchRows(4096) * 4096).toBeLessThanOrEqual(65_535);
  });
});

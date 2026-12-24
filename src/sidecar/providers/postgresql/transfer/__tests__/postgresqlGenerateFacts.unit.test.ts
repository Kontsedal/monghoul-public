import { describe, expect, it } from 'bun:test';
import { generateTableOf, parentPrivilegeText } from '@shared/providers/sql/sqlGenerate';
import { parsePostgresqlType } from '@shared/providers/sql/sqlGenerateTypes';
import {
  foreignKeysOfRows,
  type GenerateForeignKeyRow,
  type GenerateTypeRow,
  maximumExpression,
  typesOfRows
} from '@sidecar/providers/postgresql/transfer/postgresqlGenerateFacts';

/**
 * The row mapping of PostgreSQL's generation facts: the catalog's type rows to parsed types with
 * their hints, the foreign key rows to keys with samples or the privilege text, the maximum's
 * expression per type, and the join of the import's table with the facts. The live reads are in
 * `tests/integration/providers/postgresql/transfer/postgresqlGenerateFacts.integration.test.ts`.
 */

const typeRow = (over: Partial<GenerateTypeRow> & { name: string; type: string }) => ({
  typtype: 'b',
  typcategory: 'N',
  base_type: null,
  enum_labels: null,
  element_typtype: null,
  element_typcategory: null,
  element_base_type: null,
  element_enum_labels: null,
  can_select: true,
  ...over
});

describe('typesOfRows', () => {
  it('parses each type with its enum labels, domain base and array element', () => {
    const types = typesOfRows([
      typeRow({ name: 'id', type: 'integer' }),
      typeRow({ name: 'mood', type: 'shop.mood', typtype: 'e', enum_labels: ['ok', 'sad'] }),
      typeRow({
        name: 'code',
        type: 'shop.code',
        typtype: 'd',
        typcategory: 'S',
        base_type: 'character varying(5)'
      }),
      typeRow({
        name: 'moods',
        type: 'shop.mood[]',
        typcategory: 'A',
        element_typtype: 'e',
        element_typcategory: 'E',
        element_enum_labels: ['ok']
      }),
      typeRow({ name: 'note', type: 'citext', typcategory: 'S' })
    ]);
    expect(types['id']?.kind).toBe('integer');
    expect(types['mood']).toEqual({ kind: 'enum', text: 'shop.mood', labels: ['ok', 'sad'] });
    expect(types['code']).toMatchObject({ kind: 'text', text: 'shop.code', length: 5 });
    expect(types['moods']).toMatchObject({
      kind: 'array',
      element: { kind: 'enum', labels: ['ok'] }
    });
    expect(types['note']?.kind).toBe('text');
  });

  it('sends no labels for an enum over 500, as the grid editor does', () => {
    const labels = Array.from({ length: 501 }, (_, n) => `l${n}`);
    const types = typesOfRows([
      typeRow({ name: 'big', type: 'shop.big', typtype: 'e', enum_labels: labels })
    ]);
    expect(types['big']).toEqual({ kind: 'enum', text: 'shop.big' });
  });
});

const keyRow = (over: Partial<GenerateForeignKeyRow> = {}): GenerateForeignKeyRow => ({
  name: 'fk_owner',
  columns: ['owner'],
  parent_oid: '1',
  parent_schema: 'shop',
  parent_name: 'people',
  parent_columns: ['id'],
  can_select: true,
  ...over
});

describe('foreignKeysOfRows', () => {
  it('joins each key with its sample', () => {
    expect(foreignKeysOfRows([keyRow()], new Map([['fk_owner', [['1'], ['2']]]]))).toEqual([
      {
        name: 'fk_owner',
        columns: ['owner'],
        parent: { schema: 'shop', name: 'people' },
        parentColumns: ['id'],
        sample: [['1'], ['2']],
        refusal: null
      }
    ]);
    expect(foreignKeysOfRows([keyRow()], new Map())[0]?.sample).toEqual([]);
  });

  it('gives a parent the user may not read no sample and the privilege text', () => {
    const [key] = foreignKeysOfRows(
      [keyRow({ can_select: false })],
      new Map([['fk_owner', [['1']]]])
    );
    expect(key?.sample).toEqual([]);
    expect(key?.refusal).toBe(parentPrivilegeText({ schema: 'shop', name: 'people' }));
    expect(key?.refusal).toBe('You have no SELECT privilege on shop.people.');
  });
});

const pg = parsePostgresqlType;

describe('maximumExpression', () => {
  it('reads a number, money through numeric, a date and a timestamp in UTC', () => {
    expect(maximumExpression('id', pg('bigint'))).toBe('pg_catalog.max("id")::pg_catalog.text');
    expect(maximumExpression('cost', pg('money'))).toBe(
      'pg_catalog.max("cost")::pg_catalog.numeric::pg_catalog.text'
    );
    expect(maximumExpression('Day', pg('date'))).toBe('pg_catalog.max("Day")::pg_catalog.text');
    expect(maximumExpression('at', pg('timestamp with time zone'))).toBe(
      `pg_catalog.to_char(pg_catalog.max("at") AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
    );
    expect(maximumExpression('at', pg('timestamp without time zone'))).toBe(
      `pg_catalog.to_char(pg_catalog.max("at"), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
    );
  });

  it('reads no maximum of a text, a uuid or a boolean', () => {
    for (const type of ['text', 'uuid', 'boolean', 'time without time zone']) {
      expect(maximumExpression('c', pg(type))).toBeNull();
    }
  });
});

describe('generateTableOf', () => {
  it('joins the import table with the facts: types, unique sets, keys, maxima', () => {
    const table = generateTableOf(
      'postgresql',
      {
        columns: [
          {
            name: 'id',
            type: 'integer',
            nullable: false,
            hasDefault: true,
            inKey: true,
            refusal: null
          },
          {
            name: 'a',
            type: 'text',
            nullable: true,
            hasDefault: false,
            inKey: false,
            refusal: null
          },
          {
            name: 'b',
            type: 'point',
            nullable: true,
            hasDefault: false,
            inKey: false,
            refusal: null
          }
        ],
        primaryKey: ['id'],
        fingerprint: 'fp'
      },
      {
        types: { id: pg('integer'), a: pg('text') },
        uniqueKeys: [['id'], ['a', 'id']],
        foreignKeys: [
          {
            name: 'fk',
            columns: ['a'],
            parent: { schema: 's', name: 'p' },
            parentColumns: ['x'],
            sample: [],
            refusal: null
          }
        ],
        checkCount: 3,
        maxima: { id: '9' }
      }
    );
    expect(table.columns.map((c) => [c.name, c.unique, c.foreignKey, c.maximum])).toEqual([
      ['id', true, null, '9'],
      ['a', true, 'fk', null],
      ['b', false, null, null]
    ]);
    expect(table.columns[2]?.value).toEqual({ kind: 'unsupported', text: 'point' });
    expect(table).toMatchObject({ engine: 'postgresql', checkCount: 3, fingerprint: 'fp' });
  });
});

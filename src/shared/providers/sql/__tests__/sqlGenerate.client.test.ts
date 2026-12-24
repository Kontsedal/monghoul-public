import {
  checkNote,
  compoundParentKeyOf,
  compoundParentNullText,
  defaultFieldsOf,
  defaultGeneratorOf,
  defaultValueConfig,
  foreignKeyPartText,
  GENERATE_COUNT_TEXT,
  GENERATE_NO_COLUMN_TEXT,
  generateNestedText,
  generateNotes,
  generateProblem,
  generateRequiredText,
  generateTableOf,
  noForeignKeyText,
  notNullText,
  overlappingKeysText,
  parentEmptyText,
  parentNullNote,
  type SqlGenerateColumn,
  type SqlGenerateField,
  type SqlGenerateForeignKey,
  type SqlGenerateTable,
  sequenceRangeText,
  sequenceStart,
  sequenceTypeText,
  uniqueBooleanText,
  uniqueLengthText,
  uniqueRangeText,
  uniqueTextLength,
  unsupportedRequiredText,
  unsupportedTypeText
} from '@shared/providers/sql/sqlGenerate';
import {
  clampRange,
  decimalLimit,
  parseClickhouseType,
  parsePostgresqlType
} from '@shared/providers/sql/sqlGenerateTypes';
import { describe, expect, it } from 'vitest';

/**
 * Generate Data for a SQL table, the shared pure part: the type parsers of both engines, the
 * default generator of every type, the range clamps, and every text `generateProblem` and
 * `generateNotes` give.
 */

const pg = (text: string, hints?: Parameters<typeof parsePostgresqlType>[1]) =>
  parsePostgresqlType(text, hints);

describe('parsePostgresqlType', () => {
  it('reads the integer widths with their bounds', () => {
    expect(pg('smallint')).toEqual({
      kind: 'integer',
      text: 'smallint',
      min: '-32768',
      max: '32767'
    });
    expect(pg('integer').max).toBe('2147483647');
    expect(pg('bigint').min).toBe('-9223372036854775808');
  });

  it('reads numeric with and with no limit, the floats and money', () => {
    expect(pg('numeric(10,2)')).toEqual({
      kind: 'decimal',
      text: 'numeric(10,2)',
      precision: 10,
      scale: 2
    });
    expect(pg('numeric(5)')).toMatchObject({ precision: 5, scale: 0 });
    expect(pg('numeric')).toEqual({ kind: 'decimal', text: 'numeric' });
    expect(pg('real').kind).toBe('float');
    expect(pg('double precision').kind).toBe('float');
    expect(pg('money').kind).toBe('money');
  });

  it('reads the text types with their length', () => {
    expect(pg('text')).toEqual({ kind: 'text', text: 'text' });
    expect(pg('character varying(20)')).toMatchObject({ kind: 'text', length: 20 });
    expect(pg('character varying').length).toBeUndefined();
    expect(pg('character(3)')).toMatchObject({ kind: 'text', length: 3 });
    expect(pg('character')).toMatchObject({ kind: 'text', length: 1 });
    expect(pg('"char"')).toMatchObject({ kind: 'text', length: 1, bytes: true });
    expect(pg('citext', { typcategory: 'S' })).toEqual({ kind: 'text', text: 'citext' });
  });

  it('reads the time types with the fraction and the zone', () => {
    expect(pg('date').kind).toBe('date');
    expect(pg('timestamp without time zone')).toEqual({
      kind: 'timestamp',
      text: 'timestamp without time zone',
      fraction: 6
    });
    expect(pg('timestamp(3) with time zone')).toMatchObject({ fraction: 3, zone: true });
    expect(pg('time without time zone')).toMatchObject({ kind: 'time', fraction: 6 });
    expect(pg('time(0) with time zone')).toMatchObject({ kind: 'time', fraction: 0, zone: true });
    expect(pg('interval').kind).toBe('interval');
    expect(pg('interval day to second').kind).toBe('interval');
  });

  it('reads uuid, json, bytea and the network types', () => {
    for (const [text, kind] of [
      ['boolean', 'boolean'],
      ['uuid', 'uuid'],
      ['json', 'json'],
      ['jsonb', 'json'],
      ['bytea', 'bytes'],
      ['inet', 'inet'],
      ['cidr', 'cidr'],
      ['macaddr', 'mac'],
      ['macaddr8', 'mac']
    ] as const) {
      expect(pg(text).kind).toBe(kind);
    }
  });

  it('reads an enum by its hints, a domain by its base type, an array by its element', () => {
    expect(pg('shop.mood', { typtype: 'e', enumLabels: ['ok', 'sad'] })).toEqual({
      kind: 'enum',
      text: 'shop.mood',
      labels: ['ok', 'sad']
    });
    expect(pg('shop.big_enum', { typtype: 'e' })).toEqual({ kind: 'enum', text: 'shop.big_enum' });
    expect(pg('shop.code', { typtype: 'd', baseType: 'character varying(5)' })).toMatchObject({
      kind: 'text',
      text: 'shop.code',
      length: 5
    });
    expect(pg('shop.code', { typtype: 'd' }).kind).toBe('unsupported');
    expect(pg('integer[]')).toMatchObject({ kind: 'array', element: { kind: 'integer' } });
    expect(pg('character varying(4)[]').element).toMatchObject({ kind: 'text', length: 4 });
    expect(
      pg('shop.mood[]', { element: { typtype: 'e', enumLabels: ['ok'] } }).element
    ).toMatchObject({ kind: 'enum', labels: ['ok'] });
  });

  it('marks the types it does not write as unsupported', () => {
    for (const text of [
      'point',
      'int4range',
      'shop.place',
      'tsvector',
      'xml',
      'bit(3)',
      'geometry',
      'point[]'
    ]) {
      expect(pg(text).kind).toBe('unsupported');
    }
  });
});

describe('parseClickhouseType', () => {
  it('reads every integer width and sign', () => {
    expect(parseClickhouseType('Int8')).toMatchObject({ min: '-128', max: '127' });
    expect(parseClickhouseType('UInt8')).toMatchObject({ min: '0', max: '255' });
    expect(parseClickhouseType('Int64').max).toBe('9223372036854775807');
    expect(parseClickhouseType('UInt64').max).toBe('18446744073709551615');
    expect(parseClickhouseType('Int128').kind).toBe('integer');
    expect(parseClickhouseType('UInt256').max).toBe((2n ** 256n - 1n).toString());
  });

  it('reads the floats and the decimals', () => {
    expect(parseClickhouseType('Float32').kind).toBe('float');
    expect(parseClickhouseType('Float64').kind).toBe('float');
    expect(parseClickhouseType('Decimal(10, 3)')).toMatchObject({ precision: 10, scale: 3 });
    expect(parseClickhouseType('Decimal64(4)')).toMatchObject({ precision: 18, scale: 4 });
  });

  it('reads Bool, String, FixedString, the dates, UUID and the IP types', () => {
    expect(parseClickhouseType('Bool').kind).toBe('boolean');
    expect(parseClickhouseType('String')).toEqual({ kind: 'text', text: 'String' });
    expect(parseClickhouseType('FixedString(8)')).toMatchObject({ length: 8, bytes: true });
    expect(parseClickhouseType('Date').kind).toBe('date');
    expect(parseClickhouseType('Date32').kind).toBe('date');
    expect(parseClickhouseType('DateTime')).toMatchObject({ kind: 'timestamp', fraction: 0 });
    expect(parseClickhouseType("DateTime('UTC')").fraction).toBe(0);
    expect(parseClickhouseType("DateTime64(3, 'Europe/Kyiv')")).toMatchObject({
      kind: 'timestamp',
      fraction: 3
    });
    expect(parseClickhouseType('UUID').kind).toBe('uuid');
    expect(parseClickhouseType('IPv4').kind).toBe('inet');
    expect(parseClickhouseType('IPv6').kind).toBe('ipv6');
  });

  it('reads the Enum labels, quotes included', () => {
    expect(parseClickhouseType("Enum8('a' = 1, 'it\\'s' = 2, 'c' = -3)").labels).toEqual([
      'a',
      "it's",
      'c'
    ]);
    expect(parseClickhouseType("Enum16('x' = 1000)").labels).toEqual(['x']);
  });

  it('reads through Nullable and LowCardinality, and reads an Array', () => {
    expect(parseClickhouseType('Nullable(Int32)')).toMatchObject({
      kind: 'integer',
      text: 'Nullable(Int32)'
    });
    expect(parseClickhouseType('LowCardinality(Nullable(String))').kind).toBe('text');
    expect(parseClickhouseType('Array(UInt8)')).toMatchObject({
      kind: 'array',
      element: { kind: 'integer', max: '255' }
    });
  });

  it('marks the types it does not write as unsupported', () => {
    for (const text of [
      'Map(String, UInt8)',
      'Tuple(a UInt8)',
      'Nested(a UInt8)',
      'JSON',
      'Variant(String, UInt8)',
      'AggregateFunction(sum, UInt64)',
      'Array(Array(UInt8))',
      'Point'
    ]) {
      expect(parseClickhouseType(text).kind).toBe('unsupported');
    }
  });
});

describe('clampRange', () => {
  it('clamps a range to the integer width and drops the decimals', () => {
    expect(clampRange(pg('smallint'), { min: 1, max: 100_000, decimals: 2 })).toEqual({
      min: 1,
      max: 32767,
      decimals: 0
    });
    expect(clampRange(parseClickhouseType('Int8'), { min: -500, max: 10_000 })).toEqual({
      min: -128,
      max: 127,
      decimals: 0
    });
    expect(clampRange(parseClickhouseType('UInt8'), { min: 1, max: 10_000 }).max).toBe(255);
  });

  it('keeps a decimal below 10^(p-s) with the scale as its decimals', () => {
    expect(decimalLimit(pg('numeric(5,2)'))).toBeCloseTo(999.99);
    expect(clampRange(pg('numeric(5,2)'), { min: 0, max: 10_000 })).toEqual({
      min: 0,
      max: 999.99,
      decimals: 2
    });
    expect(clampRange(pg('numeric(2,2)'), { min: 0, max: 1_000 }).max).toBeCloseTo(0.99);
    expect(clampRange(pg('numeric'), { min: 0, max: 1_000, decimals: 2 })).toEqual({
      min: 0,
      max: 1_000,
      decimals: 2
    });
  });

  it('keeps the floor when the clamp empties the range', () => {
    expect(clampRange(pg('smallint'), { min: 50_000, max: 60_000 })).toEqual({
      min: 50_000,
      max: 50_000,
      decimals: 0
    });
  });
});

describe('defaultValueConfig: every type row', () => {
  const value = (text: string, hints?: Parameters<typeof parsePostgresqlType>[1]) =>
    defaultValueConfig(pg(text, hints), 'col');

  it('opens the numbers on a clamped range', () => {
    expect(value('integer')).toEqual({
      mode: 'range',
      numberRange: { min: 1, max: 10_000, decimals: 0 }
    });
    expect(value('numeric(6,3)')?.numberRange).toEqual({ min: 0, max: 999.999, decimals: 3 });
    expect(value('numeric')?.numberRange).toEqual({ min: 0, max: 1_000, decimals: 2 });
    expect(value('real')?.numberRange).toEqual({ min: 0, max: 1_000, decimals: 2 });
    expect(value('money')?.numberRange?.decimals).toBe(2);
    expect(value('interval')?.numberRange).toEqual({ min: 1, max: 30, decimals: 0 });
    expect(defaultValueConfig(parseClickhouseType('UInt8'), 'n')?.numberRange?.max).toBe(255);
  });

  it('opens the other types on Faker, a list of labels, or nothing', () => {
    expect(value('boolean')).toMatchObject({ fakerCategory: 'datatype', fakerMethod: 'boolean' });
    expect(value('text')).toMatchObject({ fakerCategory: 'lorem', fakerMethod: 'words' });
    expect(value('date')).toMatchObject({ fakerCategory: 'date', fakerMethod: 'past' });
    expect(value('timestamp with time zone')?.fakerMethod).toBe('past');
    expect(value('time without time zone')?.fakerMethod).toBe('past');
    expect(value('uuid')).toMatchObject({ fakerCategory: 'string', fakerMethod: 'uuid' });
    expect(value('bytea')?.fakerCategory).toBe('lorem');
    expect(value('inet')?.fakerMethod).toBe('ipv4');
    expect(value('cidr')?.fakerMethod).toBe('ipv4');
    expect(value('macaddr')?.fakerMethod).toBe('mac');
    expect(defaultValueConfig(parseClickhouseType('IPv6'), 'ip')?.fakerMethod).toBe('ipv6');
    expect(value('shop.mood', { typtype: 'e', enumLabels: ['ok', 'sad'] })).toEqual({
      mode: 'list',
      valueList: ['ok', 'sad']
    });
    expect(value('shop.big', { typtype: 'e' })?.fakerMethod).toBe('word');
    expect(value('json')).toBeUndefined();
    expect(value('point')).toBeUndefined();
  });

  it('picks a text column by its name when the window gives its name map', () => {
    const suggest = (name: string) =>
      name === 'email' ? { category: 'internet', method: 'email' } : undefined;
    expect(defaultValueConfig(pg('text'), 'email', suggest)?.fakerMethod).toBe('email');
    expect(defaultValueConfig(pg('text'), 'note', suggest)?.fakerMethod).toBe('words');
  });
});

const column = (over: Partial<SqlGenerateColumn> & { name: string }): SqlGenerateColumn => ({
  type: 'text',
  nullable: true,
  hasDefault: false,
  inKey: false,
  refusal: null,
  value: pg(over.type ?? 'text'),
  unique: false,
  foreignKey: null,
  maximum: null,
  ...over
});

describe('defaultGeneratorOf', () => {
  it('turns off a refused column, an unsupported type and a column with a default', () => {
    expect(
      defaultGeneratorOf(column({ name: 'g', refusal: 'g is a generated column.' })).node.enabled
    ).toBe(false);
    expect(defaultGeneratorOf(column({ name: 'p', type: 'point' })).node.enabled).toBe(false);
    expect(
      defaultGeneratorOf(column({ name: 'id', type: 'integer', hasDefault: true })).node.enabled
    ).toBe(false);
    expect(defaultGeneratorOf(column({ name: 'note' })).node).toMatchObject({
      id: 'sql:note',
      name: 'note',
      type: 'string',
      enabled: true,
      nullProbability: 0
    });
  });

  it('counts a unique integer up, picks a foreign key from the parent, keeps unique', () => {
    const id = defaultGeneratorOf(column({ name: 'id', type: 'integer', unique: true }));
    expect(id.source).toBe('sequence');
    expect(id.node.unique).toBe(true);
    expect(
      defaultGeneratorOf(column({ name: 'owner', type: 'integer', foreignKey: 'fk_owner' })).source
    ).toBe('parent');
    expect(defaultGeneratorOf(column({ name: 'code', unique: true })).source).toBe('value');
  });

  it('gives a json column a sub-tree and an array column an array config', () => {
    expect(defaultGeneratorOf(column({ name: 'doc', type: 'jsonb' })).node).toMatchObject({
      type: 'object',
      children: []
    });
    expect(defaultGeneratorOf(column({ name: 'nums', type: 'integer[]' })).node).toMatchObject({
      type: 'array',
      arrayConfig: {
        minLength: 1,
        maxLength: 5,
        elementType: 'number',
        elementValueConfig: { mode: 'range' }
      }
    });
    expect(
      defaultGeneratorOf(column({ name: 'docs', type: 'json[]' })).node.arrayConfig
    ).toMatchObject({ elementType: 'object', elementChildren: [] });
  });
});

const FK: SqlGenerateForeignKey = {
  name: 'fk_owner',
  columns: ['owner'],
  parent: { schema: 'shop', name: 'people' },
  parentColumns: ['id'],
  sample: [['1'], ['2']],
  refusal: null
};

const PAIR: SqlGenerateForeignKey = {
  name: 'fk_pair',
  columns: ['region', 'num'],
  parent: { schema: 'shop', name: 'places' },
  parentColumns: ['region', 'n'],
  sample: [['eu', '1']],
  refusal: null
};

function table(over: Partial<SqlGenerateTable> = {}): SqlGenerateTable {
  return {
    engine: 'postgresql',
    columns: [
      column({ name: 'id', type: 'integer', nullable: false, inKey: true, unique: true }),
      column({ name: 'note' }),
      column({ name: 'owner', type: 'integer', foreignKey: 'fk_owner' }),
      column({ name: 'made', type: 'timestamp with time zone', hasDefault: true })
    ],
    primaryKey: ['id'],
    foreignKeys: [FK],
    checkCount: 0,
    fingerprint: 'fp',
    ...over
  };
}

const fieldsOf = (t: SqlGenerateTable) => defaultFieldsOf(t);
const set = (
  fields: SqlGenerateField[],
  name: string,
  change: (field: SqlGenerateField) => void
): SqlGenerateField[] =>
  fields.map((field) => {
    if (field.column !== name) return field;
    const copy = structuredClone(field);
    change(copy);
    return copy;
  });

describe('generateProblem', () => {
  it('passes the default tree of a table', () => {
    expect(generateProblem(table(), fieldsOf(table()), 500)).toBeNull();
  });

  it('refuses a count out of 1 to 100,000 and no column on', () => {
    expect(GENERATE_COUNT_TEXT).toBe('Generate 1 to 100,000 rows.');
    expect(generateProblem(table(), fieldsOf(table()), 0)).toBe(GENERATE_COUNT_TEXT);
    expect(generateProblem(table(), fieldsOf(table()), 100_001)).toBe(GENERATE_COUNT_TEXT);
    expect(generateProblem(table(), fieldsOf(table()), 1.5)).toBe(GENERATE_COUNT_TEXT);
    const off = fieldsOf(table()).map((f) => ({ ...f, node: { ...f.node, enabled: false } }));
    expect(generateProblem(table(), off, 10)).toBe(GENERATE_NO_COLUMN_TEXT);
  });

  it('names an unknown, a refused and a repeated column with the import texts', () => {
    const fields = fieldsOf(table());
    const extra = { ...(fields[1] as SqlGenerateField), column: 'nope' };
    expect(generateProblem(table(), [...fields, extra], 1)).toBe('The table has no column nope.');
    expect(generateProblem(table(), [...fields, fields[1] as SqlGenerateField], 1)).toBe(
      'Two fields are mapped to note.'
    );
    const refused = table({
      columns: [...table().columns, column({ name: 'g', refusal: 'g is a generated column.' })]
    });
    const on = set(fieldsOf(refused), 'g', (f) => {
      f.node.enabled = true;
    });
    expect(generateProblem(refused, on, 1)).toBe('g is a generated column.');
  });

  it('names a required column left off, and one whose type it cannot write', () => {
    const off = set(fieldsOf(table()), 'id', (f) => {
      f.node.enabled = false;
    });
    expect(generateProblem(table(), off, 1)).toBe(generateRequiredText(['id']));
    expect(generateRequiredText(['a', 'b'])).toBe(
      'Turn on a, b: they have no default and cannot be NULL.'
    );
    const shaped = table({
      columns: [...table().columns, column({ name: 'spot', type: 'point', nullable: false })]
    });
    expect(generateProblem(shaped, fieldsOf(shaped), 1)).toBe(
      unsupportedRequiredText('spot', 'point')
    );
    const on = set(fieldsOf(shaped), 'spot', (f) => {
      f.node.enabled = true;
    });
    expect(generateProblem(shaped, on, 1)).toBe(unsupportedTypeText('spot', 'point'));
    const nullable = table({
      columns: [...table().columns, column({ name: 'spot', type: 'point' })]
    });
    expect(generateProblem(nullable, fieldsOf(nullable), 1)).toBeNull();
  });

  it('refuses NULL in a NOT NULL column, a count up on text and a parent with no foreign key', () => {
    const nulls = set(fieldsOf(table()), 'id', (f) => {
      f.node.nullProbability = 10;
    });
    expect(generateProblem(table(), nulls, 1)).toBe(notNullText('id'));
    const counted = set(fieldsOf(table()), 'note', (f) => {
      f.source = 'sequence';
    });
    expect(generateProblem(table(), counted, 1)).toBe(sequenceTypeText('note', 'text'));
    const parent = set(fieldsOf(table()), 'note', (f) => {
      f.source = 'parent';
    });
    expect(generateProblem(table(), parent, 1)).toBe(noForeignKeyText('note'));
  });

  it('refuses a unique column that cannot hold the count', () => {
    const flags = table({
      columns: [...table().columns, column({ name: 'flag', type: 'boolean', unique: true })]
    });
    expect(generateProblem(flags, fieldsOf(flags), 2)).toBeNull();
    expect(generateProblem(flags, fieldsOf(flags), 3)).toBe(uniqueBooleanText('flag'));

    const short = table({
      columns: [
        ...table().columns,
        column({ name: 'code', type: 'character varying(9)', unique: true })
      ]
    });
    expect(uniqueTextLength(999)).toBe(10);
    expect(generateProblem(short, fieldsOf(short), 99)).toBeNull();
    expect(generateProblem(short, fieldsOf(short), 999)).toBe(uniqueLengthText('code', 9, 10, 999));
    expect(uniqueLengthText('code', 9, 10, 1000)).toBe(
      'code is unique and holds 9 characters. 1,000 rows need at least 10.'
    );

    const small = table({
      columns: [
        column({ name: 'id', type: 'smallint', nullable: false, unique: true, maximum: '32760' })
      ],
      foreignKeys: []
    });
    expect(sequenceStart(small.columns[0] as SqlGenerateColumn)).toBe(32761n);
    expect(generateProblem(small, fieldsOf(small), 7)).toBeNull();
    expect(generateProblem(small, fieldsOf(small), 8)).toBe(
      uniqueRangeText('id', 'smallint', '32761', '32767')
    );
  });

  it('starts a count up past the maximum, at 1 for an empty table or a negative maximum', () => {
    expect(sequenceStart({ maximum: null })).toBe(1n);
    expect(sequenceStart({ maximum: '41' })).toBe(42n);
    expect(sequenceStart({ maximum: '12.75' })).toBe(13n);
    expect(sequenceStart({ maximum: '-5' })).toBe(1n);
    expect(sequenceStart({ maximum: '9223372036854775806' })).toBe(9223372036854775807n);
  });

  it('refuses an empty parent for a NOT NULL key, and passes a nullable one with a note', () => {
    const empty = { ...FK, sample: [] };
    const notNull = table({
      columns: table().columns.map((c) => (c.name === 'owner' ? { ...c, nullable: false } : c)),
      foreignKeys: [empty]
    });
    expect(generateProblem(notNull, fieldsOf(notNull), 1)).toBe(parentEmptyText(empty));
    // A NOT NULL key gets the refusal, never the NULL note.
    expect(generateNotes(notNull, fieldsOf(notNull))).toEqual([]);
    expect(parentEmptyText(empty)).toBe(
      'owner must pick a row of shop.people, and it has no rows. Generate rows into shop.people first.'
    );
    const nullable = table({ foreignKeys: [empty] });
    expect(generateProblem(nullable, fieldsOf(nullable), 1)).toBeNull();
    expect(generateNotes(nullable, fieldsOf(nullable))).toEqual([parentNullNote(empty)]);
    expect(parentNullNote(empty)).toBe('owner takes NULL in every row: shop.people has no rows.');
  });

  it('refuses a parent it cannot read with the privilege text for a NOT NULL key', () => {
    const hidden = { ...FK, sample: [], refusal: 'You have no SELECT privilege on shop.people.' };
    const notNull = table({
      columns: table().columns.map((c) => (c.name === 'owner' ? { ...c, nullable: false } : c)),
      foreignKeys: [hidden]
    });
    expect(generateProblem(notNull, fieldsOf(notNull), 1)).toBe(
      'You have no SELECT privilege on shop.people.'
    );
    expect(generateNotes(table({ foreignKeys: [hidden] }), fieldsOf(table()))).toEqual([
      'owner takes NULL in every row: You have no SELECT privilege on shop.people.'
    ]);
  });

  it('takes a compound key whole or not at all', () => {
    const pairTable = table({
      columns: [
        column({ name: 'id', type: 'integer', nullable: false, unique: true }),
        column({ name: 'region', nullable: false, foreignKey: 'fk_pair' }),
        column({ name: 'num', type: 'integer', nullable: false, foreignKey: 'fk_pair' })
      ],
      foreignKeys: [PAIR]
    });
    expect(generateProblem(pairTable, fieldsOf(pairTable), 5)).toBeNull();
    const part = set(fieldsOf(pairTable), 'num', (f) => {
      f.source = 'value';
    });
    expect(generateProblem(pairTable, part, 5)).toBe(foreignKeyPartText(PAIR));
    expect(foreignKeyPartText(PAIR)).toBe(
      'Pick parent rows for every column of the foreign key fk_pair (region, num), or for none of them.'
    );
    const empty = { ...PAIR, sample: [] };
    expect(generateProblem({ ...pairTable, foreignKeys: [empty] }, fieldsOf(pairTable), 5)).toBe(
      parentEmptyText(empty)
    );
  });

  it('notes the CHECK constraints the run does not read', () => {
    expect(generateNotes(table({ checkCount: 2 }), fieldsOf(table()))).toEqual([checkNote(2)]);
    expect(checkNote(1)).toBe(
      'The table has 1 CHECK constraint. Monghoul does not read them: a row that fails one stops the run.'
    );
    expect(generateNotes(table(), fieldsOf(table()))).toEqual([]);
  });
});

describe('ClickHouse in the shared part', () => {
  it('reads the zone of a DateTime and a DateTime64', () => {
    expect(parseClickhouseType("DateTime('Europe/Kyiv')").timeZone).toBe('Europe/Kyiv');
    expect(parseClickhouseType("DateTime64(3, 'Asia/Tokyo')").timeZone).toBe('Asia/Tokyo');
    expect(parseClickhouseType('DateTime').timeZone).toBeUndefined();
  });

  it('counts a sorting key integer up, though ClickHouse keeps no unique key', () => {
    const key = column({ name: 'k', type: 'integer', inKey: true });
    expect(defaultGeneratorOf(key).source).toBe('sequence');
    expect(defaultGeneratorOf(key).node.unique).toBeUndefined();
  });

  it('puts generation text on a refused column and lets the server fill it', () => {
    const t = generateTableOf(
      'clickhouse',
      {
        columns: [
          {
            name: 'id',
            type: 'UInt32',
            nullable: false,
            hasDefault: false,
            inKey: true,
            refusal: null
          },
          {
            name: 'tags',
            type: 'Array(String)',
            nullable: false,
            hasDefault: false,
            inKey: false,
            refusal: 'tags has the type Array, which the import cannot write exactly.'
          }
        ],
        primaryKey: ['id'],
        fingerprint: 'fp'
      },
      {
        types: { id: parseClickhouseType('UInt32'), tags: parseClickhouseType('Array(String)') },
        uniqueKeys: [],
        foreignKeys: [],
        checkCount: 0,
        maxima: {},
        refusals: { tags: generateNestedText('tags', 'Array(String)') }
      }
    );
    expect(t.columns[1]).toMatchObject({
      hasDefault: true,
      refusal:
        'Monghoul does not generate tags (Array(String)), because the writer cannot write it exactly. The server gives it its default, as an empty Array.'
    });
    expect(generateProblem(t, defaultFieldsOf(t), 10)).toBeNull();
  });
});

describe('foreign key and Unique capacity checks', () => {
  it('refuses parent rows for a column that two foreign keys hold', () => {
    const single = { ...FK, name: 'a_single', columns: ['a'], sample: [['1'], ['2']] };
    const pair = {
      ...PAIR,
      name: 'b_compound',
      columns: ['a', 'b'],
      parentColumns: ['a', 'b'],
      sample: [['2', '20']]
    };
    const t = generateTableOf(
      'postgresql',
      {
        columns: [
          column({ name: 'a', type: 'integer', nullable: false }),
          column({ name: 'b', type: 'integer', nullable: false })
        ],
        primaryKey: [],
        fingerprint: 'fp'
      },
      {
        types: { a: pg('integer'), b: pg('integer') },
        uniqueKeys: [],
        foreignKeys: [single, pair],
        checkCount: 0,
        maxima: {}
      }
    );
    expect(generateProblem(t, defaultFieldsOf(t), 1)).toBe(
      overlappingKeysText('a', ['a_single', 'b_compound'])
    );
    // Disjoint compound keys still work.
    expect(generateProblem(table({ foreignKeys: [FK] }), fieldsOf(table()), 1)).toBeNull();
  });

  it("the user's Unique on a field counts in the capacity check", () => {
    const flags = table({ columns: [column({ name: 'flag', type: 'boolean' })], foreignKeys: [] });
    const fields = set(fieldsOf(flags), 'flag', (f) => {
      f.node.unique = true;
    });
    expect(generateProblem(flags, fields, 3)).toBe(uniqueBooleanText('flag'));
    const small = table({
      columns: [column({ name: 'n', type: 'smallint', nullable: false })],
      foreignKeys: []
    });
    const counted = set(fieldsOf(small), 'n', (f) => {
      f.node.unique = true;
    });
    expect(generateProblem(small, counted, 40_000)).toBe(
      uniqueRangeText('n', 'smallint', '1', '32767')
    );
  });
});

describe('Count up and compound foreign key checks', () => {
  it('Count up on a column that is not unique checks the type range', () => {
    const small = table({ columns: [column({ name: 'n', type: 'smallint' })], foreignKeys: [] });
    const counted = set(fieldsOf(small), 'n', (f) => {
      f.source = 'sequence';
    });
    expect(generateProblem(small, counted, 40_000)).not.toBeNull();
    expect(generateProblem(small, counted, 40_000)).toBe(
      sequenceRangeText('n', 'smallint', '1', '32767')
    );
    expect(generateProblem(small, counted, 32_767)).toBeNull();
    // The generator's own values are not a count up: no range check.
    expect(generateProblem(small, fieldsOf(small), 40_000)).toBeNull();
  });

  it('Count up starts past the maximum, so the range shrinks', () => {
    const small = table({
      columns: [column({ name: 'n', type: 'smallint', maximum: '32000' })],
      foreignKeys: []
    });
    const counted = set(fieldsOf(small), 'n', (f) => {
      f.source = 'sequence';
    });
    expect(generateProblem(small, counted, 768)).not.toBeNull();
    expect(generateProblem(small, counted, 768)).toBe(
      sequenceRangeText('n', 'smallint', '32001', '32767')
    );
    expect(generateProblem(small, counted, 767)).toBeNull();
  });

  it('a column of a compound foreign key keeps its null percent at 0', () => {
    const pairTable = table({
      columns: [
        column({ name: 'region', foreignKey: 'fk_pair' }),
        column({ name: 'num', type: 'integer', foreignKey: 'fk_pair' })
      ],
      primaryKey: [],
      foreignKeys: [PAIR]
    });
    expect(generateProblem(pairTable, fieldsOf(pairTable), 5)).toBeNull();
    const nulled = set(fieldsOf(pairTable), 'num', (f) => {
      f.node.nullProbability = 10;
    });
    expect(generateProblem(pairTable, nulled, 5)).not.toBeNull();
    expect(generateProblem(pairTable, nulled, 5)).toBe(compoundParentNullText('fk_pair'));
    // The generator's own values on the same column take a null percent.
    const valued = set(nulled, 'num', (f) => {
      f.source = 'value';
    });
    const both = set(valued, 'region', (f) => {
      f.source = 'value';
    });
    expect(generateProblem(pairTable, both, 5)).toBeNull();
    expect(compoundParentKeyOf(pairTable, { foreignKey: 'fk_pair' }, 'parent')).toBe(PAIR);
    expect(compoundParentKeyOf(table(), { foreignKey: 'fk_owner' }, 'parent')).toBeNull();
  });

  it('a single-column Parent row takes a null percent', () => {
    const nulled = set(fieldsOf(table()), 'owner', (f) => {
      f.node.nullProbability = 100;
    });
    expect(generateProblem(table(), nulled, 5)).toBeNull();
  });
});

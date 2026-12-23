import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { faker } from '@faker-js/faker';
import {
  defaultFieldsOf,
  type SqlGenerateColumn,
  type SqlGenerateField,
  type SqlGenerateTable
} from '@shared/providers/sql/sqlGenerate';
import { parseClickhouseType, parsePostgresqlType } from '@shared/providers/sql/sqlGenerateTypes';
import {
  createSqlRowGenerator,
  cutText,
  formatSqlCell,
  runTag
} from '@sidecar/dataTransfer/generate/sqlRowGenerator';
import { readSource, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';

/**
 * The rows of a SQL Generate Data run: the text cell of every type, the unique rules over three
 * batches, the cut to a column's length, a parent row of a foreign key (whole tuples for a
 * compound key), the same rows from the same seeds, and Faker loaded on demand.
 */

const pg = (text: string, hints?: Parameters<typeof parsePostgresqlType>[1]) =>
  parsePostgresqlType(text, hints);
const ch = parseClickhouseType;
const AT = new Date('2026-03-04T05:06:07.089Z');

describe('formatSqlCell', () => {
  it('writes the numbers as their type holds them', () => {
    expect(formatSqlCell(pg('integer'), 5.6, 'postgresql')).toBe('6');
    expect(formatSqlCell(pg('bigint'), 9007199254740993n, 'postgresql')).toBe('9007199254740993');
    expect(formatSqlCell(pg('numeric(8,3)'), 1.5, 'postgresql')).toBe('1.500');
    expect(formatSqlCell(pg('numeric'), 1.25, 'postgresql')).toBe('1.25');
    expect(formatSqlCell(pg('money'), 3, 'postgresql')).toBe('3.00');
    expect(formatSqlCell(pg('double precision'), 0.5, 'postgresql')).toBe('0.5');
    expect(formatSqlCell(ch('Decimal(10, 2)'), 7, 'clickhouse')).toBe('7.00');
    expect(formatSqlCell(pg('interval'), 3, 'postgresql')).toBe('3 days');
  });

  it('writes booleans, dates, times and timestamps in UTC', () => {
    expect(formatSqlCell(pg('boolean'), true, 'postgresql')).toBe('true');
    expect(formatSqlCell(ch('Bool'), false, 'clickhouse')).toBe('false');
    // A fixed value typed in the generator arrives as text or a number.
    for (const [value, text] of [
      ['true', 'true'],
      [1, 'true'],
      ['false', 'false'],
      [0, 'false']
    ] as const) {
      expect(formatSqlCell(pg('boolean'), value, 'postgresql')).toBe(text);
    }
    expect(formatSqlCell(pg('date'), AT, 'postgresql')).toBe('2026-03-04');
    expect(formatSqlCell(pg('timestamp without time zone'), AT, 'postgresql')).toBe(
      '2026-03-04 05:06:07.089'
    );
    expect(formatSqlCell(pg('timestamp(0) with time zone'), AT, 'postgresql')).toBe(
      '2026-03-04 05:06:07+00'
    );
    expect(formatSqlCell(pg('time(2) without time zone'), AT, 'postgresql')).toBe('05:06:07.08');
    expect(formatSqlCell(pg('time with time zone'), AT, 'postgresql')).toBe('05:06:07.089+00');
    expect(formatSqlCell(ch('DateTime'), AT, 'clickhouse')).toBe('2026-03-04 05:06:07');
    expect(formatSqlCell(ch('DateTime64(6)'), AT, 'clickhouse')).toBe('2026-03-04 05:06:07.089000');
    expect(formatSqlCell(ch('Date32'), AT, 'clickhouse')).toBe('2026-03-04');
  });

  it('writes json text, bytea hex, network values and NULL', () => {
    expect(formatSqlCell(pg('jsonb'), { a: [1, 'x'] }, 'postgresql')).toBe('{"a":[1,"x"]}');
    expect(formatSqlCell(pg('bytea'), 'hi', 'postgresql')).toBe('\\x6869');
    expect(formatSqlCell(pg('cidr'), '10.1.2.3', 'postgresql')).toBe('10.1.2.3/32');
    expect(formatSqlCell(pg('inet'), '10.1.2.3', 'postgresql')).toBe('10.1.2.3');
    expect(formatSqlCell(pg('uuid'), 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', 'postgresql')).toBe(
      'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
    );
    expect(formatSqlCell(pg('text'), null, 'postgresql')).toBeNull();
    expect(formatSqlCell(pg('date'), 'not a date', 'postgresql')).toBeNull();
  });

  it('writes a PostgreSQL array literal and a ClickHouse array', () => {
    expect(
      formatSqlCell(pg('text[]'), ['a b', 'say "hi"', 'back\\slash', null], 'postgresql')
    ).toBe('{"a b","say \\"hi\\"","back\\\\slash",NULL}');
    expect(formatSqlCell(pg('integer[]'), [1, 2.4], 'postgresql')).toBe('{"1","2"}');
    expect(formatSqlCell(pg('jsonb[]'), [{ a: 1 }], 'postgresql')).toBe('{"{\\"a\\":1}"}');
    expect(formatSqlCell(ch('Array(UInt8)'), [1, 2], 'clickhouse')).toBe('[1,2]');
    expect(formatSqlCell(ch('Array(String)'), ["it's"], 'clickhouse')).toBe("['it\\'s']");
  });

  it('cuts a text to its length, in characters or in UTF-8 bytes, keeping a tail whole', () => {
    expect(formatSqlCell(pg('character varying(5)'), 'abcdefgh', 'postgresql')).toBe('abcde');
    expect(formatSqlCell(ch('FixedString(5)'), 'ééé', 'clickhouse')).toBe('éé');
    expect(cutText(pg('character varying(8)'), 'abcdefgh', '-x-12')).toBe('abc-x-12');
    expect(cutText(pg('text'), 'abc', '-x-1')).toBe('abc-x-1');
    expect(cutText(pg('character varying(3)'), 'abc', '-x-12')).toBe('abc');
  });
});

const column = (over: Partial<SqlGenerateColumn> & { name: string }): SqlGenerateColumn => ({
  type: over.type ?? 'text',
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

function table(columns: SqlGenerateColumn[], over: Partial<SqlGenerateTable> = {}) {
  return {
    engine: 'postgresql' as const,
    columns,
    primaryKey: [],
    foreignKeys: [],
    checkCount: 0,
    fingerprint: 'fp',
    ...over
  };
}

describe('createSqlRowGenerator: the unique rules', () => {
  it('keeps every unique value distinct over three batches', async () => {
    const t = table([
      column({ name: 'id', type: 'integer', nullable: false, unique: true, maximum: '41' }),
      column({ name: 'code', type: 'character varying(12)', unique: true }),
      column({ name: 'at', type: 'timestamp with time zone', unique: true }),
      column({ name: 'day', type: 'date', unique: true }),
      column({ name: 'note' })
    ]);
    const fields = defaultFieldsOf(t);
    // A literal repeats in every row: only the unique rule can tell the rows apart.
    for (const field of fields) {
      if (field.column === 'code')
        field.node.valueConfig = { mode: 'literal', literalValue: 'sku' };
    }
    const generator = await createSqlRowGenerator({ table: t, fields });
    expect(generator.columns).toEqual(['id', 'code', 'at', 'day', 'note']);
    const rows = [
      ...generator.rows(500, 0),
      ...generator.rows(500, 500),
      ...generator.rows(500, 1000)
    ];
    expect(rows).toHaveLength(1500);
    expect(rows[0]?.place).toBe('row 1');
    expect(rows[1499]?.place).toBe('row 1500');
    const columnOf = (at: number) => rows.map((row) => row.cells[at]);
    expect(columnOf(0)[0]).toBe('42');
    expect(columnOf(0)[1499]).toBe('1541');
    for (let at = 0; at < 4; at++) expect(new Set(columnOf(at)).size).toBe(1500);
    const codes = columnOf(1) as string[];
    expect(codes[0]).toBe(`sku-${generator.tag}-1`);
    expect(codes[1499]).toBe(`sk-${generator.tag}-1500`);
    expect(codes.every((code) => code.length <= 12)).toBe(true);
  });

  it('gives a second run another tag, so a unique text does not repeat the first run', () => {
    let n = 0;
    const draws = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
    const random = () => draws[n++ % draws.length] ?? 0;
    expect(runTag(random)).not.toBe(runTag(random));
    expect(runTag(() => 0)).toBe('aaaa');
  });

  it('cuts a text that is not unique to varchar(n)', async () => {
    const t = table([column({ name: 'short', type: 'character varying(4)' })]);
    const fields = defaultFieldsOf(t);
    const generator = await createSqlRowGenerator({ table: t, fields });
    const cells = [...generator.rows(200)].map((row) => row.cells[0] as string);
    expect(cells.every((cell) => [...cell].length <= 4)).toBe(true);
    expect(cells.some((cell) => cell.length === 4)).toBe(true);
  });

  it('writes NULL by the null percent, and leaves out a column that is off', async () => {
    const t = table([column({ name: 'a' }), column({ name: 'b', hasDefault: true })]);
    const fields = defaultFieldsOf(t);
    (fields[0] as SqlGenerateField).node.nullProbability = 100;
    const generator = await createSqlRowGenerator({ table: t, fields });
    expect(generator.columns).toEqual(['a']);
    expect(generator.row(0)).toEqual([null]);
  });
});

describe('createSqlRowGenerator: parent rows', () => {
  const pair = {
    name: 'fk_pair',
    columns: ['region', 'num'],
    parent: { schema: 'shop', name: 'places' },
    parentColumns: ['region', 'n'],
    sample: [
      ['eu', '1'],
      ['us', '2'],
      ['ap', '3']
    ],
    refusal: null
  };

  it('takes a whole parent tuple for a compound key', async () => {
    const t = table(
      [
        column({ name: 'num', type: 'integer', foreignKey: 'fk_pair' }),
        column({ name: 'region', foreignKey: 'fk_pair' })
      ],
      { foreignKeys: [pair] }
    );
    const generator = await createSqlRowGenerator({ table: t, fields: defaultFieldsOf(t) });
    const seen = new Set<string>();
    for (const row of generator.rows(300)) {
      const [num, region] = row.cells;
      seen.add(`${region}:${num}`);
    }
    expect([...seen].sort()).toEqual(['ap:3', 'eu:1', 'us:2']);
  });

  it('writes NULL when the parent has no rows', async () => {
    const t = table([column({ name: 'num', type: 'integer', foreignKey: 'fk_pair' })], {
      foreignKeys: [{ ...pair, columns: ['num'], parentColumns: ['n'], sample: [] }]
    });
    const generator = await createSqlRowGenerator({ table: t, fields: defaultFieldsOf(t) });
    expect(generator.row(0)).toEqual([null]);
  });
});

/** A small seeded generator (the demo seed's mulberry32). */
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('createSqlRowGenerator: one run from the same seeds', () => {
  const realRandom = Math.random;
  afterEach(() => {
    Math.random = realRandom;
    setSystemTime();
  });

  it('makes the same rows from the same seeds of Faker, Math.random, the clock and the run', async () => {
    const t = table([
      column({ name: 'id', type: 'integer', unique: true }),
      column({ name: 'email', type: 'text', unique: true }),
      column({ name: 'at', type: 'timestamp with time zone' }),
      column({ name: 'price', type: 'numeric(8,2)' }),
      column({ name: 'tags', type: 'text[]' }),
      column({ name: 'doc', type: 'jsonb' }),
      column({ name: 'uid', type: 'uuid' }),
      column({ name: 'ok', type: 'boolean' })
    ]);
    const once = async () => {
      faker.seed(7);
      Math.random = mulberry32(7);
      setSystemTime(new Date('2026-10-28T12:00:00Z'));
      const generator = await createSqlRowGenerator({
        table: t,
        fields: defaultFieldsOf(t),
        random: mulberry32(99)
      });
      return { tag: generator.tag, rows: [...generator.rows(50)] };
    };
    const first = await once();
    const second = await once();
    expect(second).toEqual(first);
    expect(new Set(first.rows.map((row) => row.cells[1])).size).toBe(50);
  });
});

describe('Faker on demand', () => {
  /** Whether a file loads the generator or Faker at its start: a static value import. */
  const loadsAtStart = (file: SourceFile) =>
    file.imports.some(
      (each) =>
        each.kind === 'static' &&
        !each.typeOnly &&
        (each.specifier.startsWith('@faker-js') || each.specifier === './dataGenerator')
    );

  it('reaches the generator and Faker only through a dynamic import', () => {
    const file = readSource('src/sidecar/dataTransfer/generate/sqlRowGenerator.ts');
    expect(loadsAtStart(file)).toBe(false);
    // The control: the generator is loaded, by an import() the matcher sees.
    expect(file.imports).toContainEqual({
      specifier: './dataGenerator',
      typeOnly: false,
      kind: 'import',
      names: ['*']
    });
    const planted = sampleSource('src/sidecar/x.ts', "import { faker } from '@faker-js/faker';");
    expect(loadsAtStart(planted)).toBe(true);
  });
});

describe('createSqlRowGenerator: a unique date steps past the maximum', () => {
  it('starts a date a day and a timestamp a millisecond past the column maximum', async () => {
    const t = table([
      column({ name: 'day', type: 'date', unique: true, maximum: '2026-01-31' }),
      column({
        name: 'at',
        type: 'timestamp with time zone',
        unique: true,
        maximum: '2026-01-31T23:59:59.999Z'
      })
    ]);
    const generator = await createSqlRowGenerator({ table: t, fields: defaultFieldsOf(t) });
    expect(generator.row(0)).toEqual(['2026-02-01', '2026-02-01 00:00:00.000+00']);
    expect(generator.row(2)).toEqual(['2026-02-03', '2026-02-01 00:00:00.002+00']);
  });
});

describe('createSqlRowGenerator: json and array sub-trees', () => {
  it('writes a jsonb sub-tree as JSON text and a text[] array as a PostgreSQL literal', async () => {
    const t = table([
      column({ name: 'meta', type: 'jsonb' }),
      column({ name: 'tags', type: 'text[]' })
    ]);
    const fields = defaultFieldsOf(t);
    const meta = fields[0] as SqlGenerateField;
    meta.node.children = [
      {
        id: 'c1',
        name: 'plan',
        type: 'string',
        enabled: true,
        nullProbability: 0,
        valueConfig: { mode: 'literal', literalValue: 'pro "x"' }
      },
      {
        id: 'c2',
        name: 'seats',
        type: 'number',
        enabled: true,
        nullProbability: 0,
        valueConfig: { mode: 'range', numberRange: { min: 3, max: 3, decimals: 0 } }
      }
    ];
    const tags = fields[1] as SqlGenerateField;
    tags.node.arrayConfig = {
      minLength: 2,
      maxLength: 2,
      elementType: 'string',
      elementValueConfig: { mode: 'list', valueList: ['a,b'] }
    };
    const generator = await createSqlRowGenerator({ table: t, fields });
    const [json, array] = generator.row(0);
    expect(JSON.parse(json as string)).toEqual({ plan: 'pro "x"', seats: 3 });
    expect(array).toBe('{"a,b","a,b"}');
  });
});

describe('createSqlRowGenerator: unique values on timestamp and number fields', () => {
  it('a unique timestamp(0) steps a second, past its maximum, so no two rows repeat', async () => {
    const t = table([
      column({
        name: 'at',
        type: 'timestamp(0) without time zone',
        unique: true,
        maximum: '2026-01-01T00:00:00.000Z'
      }),
      column({ name: 'at2', type: 'timestamp(2) with time zone', unique: true })
    ]);
    const fields = defaultFieldsOf(t);
    (fields[1] as SqlGenerateField).node.valueConfig = {
      mode: 'literal',
      literalValue: '2026-05-05T10:00:00.987Z'
    };
    const generator = await createSqlRowGenerator({ table: t, fields });
    expect(generator.row(0)).toEqual(['2026-01-01 00:00:01', '2026-05-05 10:00:00.98+00']);
    expect(generator.row(1)).toEqual(['2026-01-01 00:00:02', '2026-05-05 10:00:00.99+00']);
    const many = [...generator.rows(500)].map((row) => row.cells[1]);
    expect(new Set(many).size).toBe(500);
  });

  it("the user's Unique on a number field counts up, whatever its value config", async () => {
    const t = table([column({ name: 'n', type: 'integer', nullable: false })]);
    const fields = defaultFieldsOf(t);
    const n = fields[0] as SqlGenerateField;
    n.node.unique = true;
    n.node.valueConfig = { mode: 'literal', literalValue: '7' };
    const generator = await createSqlRowGenerator({ table: t, fields });
    expect([generator.row(0), generator.row(1)]).toEqual([['1'], ['2']]);
  });
});

describe('createSqlRowGenerator: Count up and Parent rows with a null percent', () => {
  const owners = {
    name: 'fk_owner',
    columns: ['owner'],
    parent: { schema: 'shop', name: 'people' },
    parentColumns: ['id'],
    sample: [['7'], ['8']],
    refusal: null
  };

  it('Count up writes NULL by the null percent', async () => {
    const t = table([column({ name: 'n', type: 'smallint' })]);
    const fields = defaultFieldsOf(t);
    const n = fields[0] as SqlGenerateField;
    n.source = 'sequence';
    n.node.nullProbability = 100;
    const generator = await createSqlRowGenerator({ table: t, fields });
    expect([generator.row(0), generator.row(1)]).toEqual([[null], [null]]);
  });

  it('Count up at 50 percent writes NULL for a low draw and the count for a high one', async () => {
    const t = table([column({ name: 'n', type: 'integer' })]);
    const fields = defaultFieldsOf(t);
    const n = fields[0] as SqlGenerateField;
    n.source = 'sequence';
    n.node.nullProbability = 50;
    let at = 0;
    // The first draw is the run's tag (4 characters), then one draw a row.
    const draws = [0, 0, 0, 0, 0.2, 0.8];
    const generator = await createSqlRowGenerator({
      table: t,
      fields,
      random: () => draws[at++] ?? 0.9
    });
    expect([generator.row(0), generator.row(1)]).toEqual([[null], ['2']]);
  });

  it('a single-column Parent row writes NULL by the null percent', async () => {
    const t = table([column({ name: 'owner', type: 'integer', foreignKey: 'fk_owner' })], {
      foreignKeys: [owners]
    });
    const fields = defaultFieldsOf(t);
    expect((fields[0] as SqlGenerateField).source).toBe('parent');
    (fields[0] as SqlGenerateField).node.nullProbability = 100;
    const generator = await createSqlRowGenerator({ table: t, fields });
    expect([generator.row(0), generator.row(1)]).toEqual([[null], [null]]);
  });

  it('a null percent of 0 keeps every Count up and Parent row value', async () => {
    const t = table(
      [
        column({ name: 'n', type: 'integer' }),
        column({ name: 'owner', type: 'integer', foreignKey: 'fk_owner' })
      ],
      { foreignKeys: [owners] }
    );
    const fields = defaultFieldsOf(t);
    (fields[0] as SqlGenerateField).source = 'sequence';
    const generator = await createSqlRowGenerator({ table: t, fields });
    for (const row of generator.rows(50)) expect(row.cells.every((c) => c !== null)).toBe(true);
  });
});

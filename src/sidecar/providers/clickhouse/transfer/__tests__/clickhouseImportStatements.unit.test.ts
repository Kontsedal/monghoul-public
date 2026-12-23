import { describe, expect, it } from 'bun:test';
import { CLICKHOUSE_UPSERT_TEXT } from '@shared/providers/sql/sqlTableImport';
import { classifyClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseClassify';
import { lexClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseTokens';
import {
  type ChImportColumn,
  type ChImportEngine,
  cellRefusal,
  importColumnsOf,
  insertStatementOf,
  reviewStatementOf,
  rowOfServerError,
  tsvBody,
  tsvField,
  unwrapType
} from '@sidecar/providers/clickhouse/transfer/clickhouseImportStatements';

/**
 * ClickHouse's Import into Table helpers: the TabSeparated escapes, the value checks by type text,
 * the columns the map offers, and the statements the review plans.
 */

const column = (type: string, name = 'c', defaultKind = ''): ChImportColumn => ({
  name,
  type,
  defaultKind,
  inKey: false
});
const ok = (type: string, text: string | null) => cellRefusal(column(type), text);

const ENGINE: ChImportEngine = {
  database: 'my db',
  name: 'hi`ts',
  engine: 'MergeTree',
  sortingKey: ['id'],
  columns: [],
  fingerprint: 'f',
  timezone: 'UTC',
  views: 0
};

const classOf = (text: string) => {
  const lexed = lexClickhouse(text);
  if (!lexed.ok) throw new Error(lexed.message);
  return classifyClickhouse(lexed.tokens);
};

describe('the TabSeparated field', () => {
  it('escapes a backslash, a tab, a line feed, a carriage return, a NUL, a backspace and a form feed', () => {
    expect(tsvField('a\\b')).toBe('a\\\\b');
    expect(tsvField('a\tb\nc\rd\0e\bf\fg')).toBe('a\\tb\\nc\\rd\\0e\\bf\\fg');
    // The text \N stays a string, never NULL.
    expect(tsvField('\\N')).toBe('\\\\N');
    expect(tsvField('')).toBe('');
    expect(tsvField('ünïcode 字')).toBe('ünïcode 字');
  });

  it('builds the body: NULL as \\N, one line a row, every value checked first', () => {
    const columns = [column('UInt32', 'id'), column('Nullable(String)', 's')];
    const body = tsvBody(columns, [
      ['1', 'a\tb'],
      ['2', null]
    ]);
    expect(body.ok).toBe(true);
    if (body.ok) expect(new TextDecoder().decode(body.body)).toBe('1\ta\\tb\n2\t\\N\n');
    const bad = tsvBody(columns, [
      ['1', 'x'],
      ['-3', 'y']
    ]);
    expect(bad).toEqual({
      ok: false,
      rowIndex: 1,
      message: 'id needs a whole number of 0 or more.'
    });
  });

  it('writes a JSON file’s string as its text', () => {
    const columns = [column('UInt32', 'id'), column('Nullable(String)', 's')];
    const body = tsvBody(columns, [[{ jsonString: '7' }, { jsonString: 'a\tb' }]]);
    expect(body.ok).toBe(true);
    if (body.ok) expect(new TextDecoder().decode(body.body)).toBe('7\ta\\tb\n');
  });
});

describe('the value checks by type text', () => {
  it('reads the value type under Nullable, LowCardinality and SimpleAggregateFunction', () => {
    expect(unwrapType('LowCardinality(Nullable(String))')).toBe('String');
    expect(unwrapType('SimpleAggregateFunction(anyLast, Nullable(Int64))')).toBe('Int64');
    expect(unwrapType('Array(Nullable(String))')).toBe('Array(Nullable(String))');
  });

  it('integers keep to their width and sign', () => {
    expect(ok('Int8', '127')).toBeNull();
    expect(ok('Int8', '128')).toBe('c needs a whole number from -128 to 127.');
    expect(ok('UInt8', '-1')).toBe('c needs a whole number of 0 or more.');
    expect(ok('UInt64', '18446744073709551615')).toBeNull();
    expect(ok('UInt256', (2n ** 256n).toString())).toContain('needs a whole number from 0');
    expect(ok('Int64', '1.5')).toBe('c needs a whole number.');
    expect(ok('Int32', '+1')).toBe('c needs a whole number.');
  });

  it('floats take nan and inf; decimals keep their scale and precision', () => {
    expect(ok('Float64', '1.5e-3')).toBeNull();
    expect(ok('Float64', 'nan')).toBeNull();
    expect(ok('Float32', '-inf')).toBeNull();
    expect(ok('Float64', 'abc')).toBe('c needs a number.');
    expect(ok('Decimal(9, 2)', '1234567.89')).toBeNull();
    expect(ok('Decimal(9, 2)', '1.234')).toBe('c takes 2 digits after the point.');
    expect(ok('Decimal(9, 2)', '12345678.9')).toBe('c takes 7 digits before the point.');
    expect(ok('Decimal64(4)', '0.1234')).toBeNull();
  });

  it('dates and times keep their range and their form', () => {
    expect(ok('Date', '2149-06-06')).toBeNull();
    expect(ok('Date', '2149-06-07')).toBe('c needs a date from 1970-01-01 to 2149-06-06.');
    expect(ok('Date', '2026-02-30')).toBe('c needs a date, as 2026-10-25.');
    expect(ok('Date32', '1900-01-01')).toBeNull();
    expect(ok("DateTime('UTC')", '2026-10-25 14:30:00')).toBeNull();
    // The server's basic form refuses a T and a zone, so the import does too.
    expect(ok('DateTime', '2026-10-25T14:30:00Z')).toContain('needs a date and time');
    expect(ok("DateTime64(3, 'UTC')", '2026-10-25 14:30:00.123')).toBeNull();
    expect(ok('DateTime64(3)', '2026-10-25 14:30:00.1234')).toContain('needs a date and time');
  });

  it('the other checked types, and the types left to the server', () => {
    expect(ok('Bool', 'TRUE')).toBeNull();
    expect(ok('Bool', 'yes')).toBe('c needs true or false.');
    expect(ok('FixedString(4)', 'abcd')).toBeNull();
    expect(ok('FixedString(4)', 'abcdé')).toBe('c takes 4 bytes at most.');
    expect(ok('UUID', '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f')).toBeNull();
    expect(ok('UUID', 'x')).toBe('c needs a UUID.');
    expect(ok('IPv4', '10.0.0.255')).toBeNull();
    expect(ok('IPv4', '10.0.0.256')).toBe('c needs an IPv4 address.');
    // The server refuses a part with a leading zero.
    expect(ok('IPv4', '010.0.0.1')).toBe('c needs an IPv4 address.');
    expect(ok('IPv6', '::1')).toBeNull();
    expect(ok("Enum8('red' = 1, 'it\\'s' = 2)", "it's")).toBeNull();
    expect(ok("Enum8('red' = 1, 'green' = 2)", '2')).toBeNull();
    expect(ok("Enum8('red' = 1, 'green' = 2)", 'blue')).toBe(
      'c needs one of its names: red, green.'
    );
    expect(ok('Array(Int64)', '[1,2]')).toBeNull();
    expect(ok('Map(String, UInt64)', 'not a map')).toBeNull();
  });

  it('a time out of its range in its zone is refused', () => {
    const at = (type: string, text: string, zone = 'UTC') => cellRefusal(column(type), text, zone);
    const range32 = 'from 1970-01-01 00:00:00 to 2106-02-07 06:28:15 UTC';
    const range64 = 'from 1900-01-01 00:00:00 to 2299-12-31 23:59:59 UTC';
    expect(at("DateTime('UTC')", '1970-01-01 00:00:00')).toBeNull();
    expect(at("DateTime('UTC')", '2106-02-07 06:28:15')).toBeNull();
    expect(at("DateTime('UTC')", '1969-12-31 23:59:59')).toBe(`c needs a time ${range32}.`);
    expect(at("DateTime('UTC')", '2106-02-07 06:28:16')).toBe(`c needs a time ${range32}.`);
    // A type with no zone is read in the session's zone; the type's own zone wins.
    expect(at('DateTime', '1970-01-01 08:59:59', 'Asia/Tokyo')).toBe(
      `c needs a time ${range32}. The server reads it in Asia/Tokyo.`
    );
    expect(at('DateTime', '1970-01-01 09:00:00', 'Asia/Tokyo')).toBeNull();
    expect(at("DateTime('UTC')", '1970-01-01 00:00:00', 'Asia/Tokyo')).toBeNull();
    expect(at("DateTime64(3, 'UTC')", '1900-01-01 00:00:00.000')).toBeNull();
    expect(at("DateTime64(3, 'UTC')", '2299-12-31 23:59:59.999')).toBeNull();
    expect(at("DateTime64(3, 'UTC')", '1899-12-31 23:59:59.999')).toBe(
      `c needs a time ${range64}.`
    );
    expect(at("DateTime64(3, 'UTC')", '2300-01-01 00:00:00')).toBe(`c needs a time ${range64}.`);
    // DateTime64(9) counts nanoseconds in an Int64.
    const range9 = 'from 1900-01-01 00:00:00 to 2262-04-11 23:47:15 UTC';
    expect(at("DateTime64(9, 'UTC')", '2262-04-11 23:47:15.123456789')).toBeNull();
    expect(at("DateTime64(9, 'UTC')", '2262-04-11 23:47:17')).toBe(`c needs a time ${range9}.`);
    expect(at("DateTime64(8, 'UTC')", '2299-12-31 23:59:59.12345678')).toBeNull();
    // 26.3 clamps a local day after 2299-12-31 though its moment is in range.
    expect(at("DateTime64(0, 'Asia/Tokyo')", '2300-01-01 08:59:59')).toBe(
      `c needs a time ${range64}. The server reads it in Asia/Tokyo.`
    );
    // A local time that the clock change skips: the server moves it by an hour.
    expect(at("DateTime('Europe/Berlin')", '2026-03-29 02:30:00')).toBe(
      'c has a time that the clock change skips in Europe/Berlin.'
    );
    expect(at("DateTime('Europe/Berlin')", '2026-03-29 03:30:00')).toBeNull();
    // A zone the runtime does not know keeps 14 hours from each end.
    expect(at('DateTime', '1970-01-01 13:59:59', 'No/Such_Zone')).toContain('needs a time');
    expect(at('DateTime', '1970-01-01 14:00:00', 'No/Such_Zone')).toBeNull();
    // With no zone (a grid key the server gave), the form is checked and not the range.
    expect(ok("DateTime('UTC')", '1969-12-31 23:59:59')).toBeNull();
  });

  it('a float that overflows or underflows, a leading zero and an IPv6 zone are refused', () => {
    expect(ok('Float64', '1e400')).toBe('c is too large for Float64.');
    expect(ok('Float64', '-1e400')).toBe('c is too large for Float64.');
    expect(ok('Float32', '1e40')).toBe('c is too large for Float32.');
    expect(ok('Float32', '3.4028234e38')).toBeNull();
    // The server's own text of the Float32 maximum rounds to it.
    expect(ok('Float32', '3.4028235e38')).toBeNull();
    expect(ok('Float32', '3.41e38')).toBe('c is too large for Float32.');
    expect(ok('BFloat16', '3.38e38')).toBeNull();
    expect(ok('BFloat16', '3.4e38')).toBe('c is too large for BFloat16.');
    expect(ok('Float64', '1e-400')).toBe('c is too small for Float64: it would be stored as 0.');
    expect(ok('Float32', '1e-50')).toBe('c is too small for Float32: it would be stored as 0.');
    expect(ok('Float64', '0.000e-400')).toBeNull();
    expect(ok('Float64', '-0')).toBeNull();
    expect(ok('Float64', 'Infinity')).toBeNull();
    expect(ok('Int32', '007')).toBe('c needs a whole number with no leading zero.');
    expect(ok('Int32', '-0')).toBeNull();
    expect(ok('UInt8', '0')).toBeNull();
    expect(ok('IPv6', 'fe80::1%eth0')).toBe('c needs an IPv6 address.');
    expect(ok('IPv6', 'fe80::1')).toBeNull();
    // A Time keeps its form and its precision.
    expect(ok('Time', '12:30:00')).toBeNull();
    expect(ok('Time', '-999:59:59')).toBeNull();
    expect(ok('Time', '25:61:61')).toBe('c needs a time of day, as 14:30:00.');
    expect(ok('Time', '1:2:3')).toBe('c needs a time of day, as 14:30:00.');
    expect(ok('Time64(3)', '12:30:00.123')).toBeNull();
    expect(ok('Time64(3)', '12:30:00.1234')).toBe('c needs a time of day, as 14:30:00.111.');
  });

  it('NULL, JSON, objects, the cell limit and broken Unicode', () => {
    expect(ok('Nullable(Int32)', null)).toBeNull();
    expect(ok('LowCardinality(Nullable(String))', null)).toBeNull();
    expect(ok('String', null)).toBe('c is not Nullable, so it cannot be empty.');
    // A JSON column is refused in the map; an object or a list into another column is one value too
    // many.
    expect(cellRefusal(column('String'), { json: '{"a":1}' })).toBe(
      'c needs one value, not an object or a list.'
    );
    expect(ok('String', 'x'.repeat(1024 * 1024 + 1))).toBe('c has a value over 1 MiB.');
    expect(ok('String', 'a\uD800b')).toBe('c has text that is not valid Unicode.');
  });
});

describe('the columns and the statements', () => {
  it('refuses a computed column, an aggregate state and a nested type; a DEFAULT may stay out of the map', () => {
    const columns = importColumnsOf({
      ...ENGINE,
      columns: [
        { name: 'id', type: 'UInt32', defaultKind: '', inKey: true },
        { name: 'label', type: 'String', defaultKind: 'DEFAULT', inKey: false },
        { name: 'day', type: 'Date', defaultKind: 'MATERIALIZED', inKey: false },
        { name: 'calc', type: 'String', defaultKind: 'ALIAS', inKey: false },
        { name: 'state', type: 'AggregateFunction(sum, UInt64)', defaultKind: '', inKey: false },
        { name: 'n', type: 'LowCardinality(Nullable(String))', defaultKind: '', inKey: false },
        { name: 'arr', type: 'Array(String)', defaultKind: '', inKey: false },
        { name: 'm', type: 'Map(String, String)', defaultKind: '', inKey: false },
        { name: 'tup', type: 'Nullable(Tuple(String, Int32))', defaultKind: '', inKey: false },
        { name: 'v', type: 'Variant(String, UInt64)', defaultKind: '', inKey: false },
        { name: 'dyn', type: 'Dynamic', defaultKind: '', inKey: false },
        { name: 'pt', type: 'Point', defaultKind: '', inKey: false },
        { name: 'js', type: 'JSON', defaultKind: '', inKey: false },
        { name: 'jt', type: 'JSON(a UInt8)', defaultKind: '', inKey: false }
      ]
    });
    expect(columns.map((c) => [c.name, c.nullable, c.hasDefault, c.inKey, c.refusal])).toEqual([
      ['id', false, false, true, null],
      ['label', false, true, false, null],
      ['day', false, false, false, 'day is a MATERIALIZED column: the server computes it.'],
      ['calc', false, false, false, 'calc is a ALIAS column: the server computes it.'],
      ['state', false, false, false, 'state holds aggregate states, which a file cannot give.'],
      ['n', true, false, false, null],
      // The server reads these fields with its own rules.
      [
        'arr',
        false,
        false,
        false,
        'arr has the type Array, which the import cannot write exactly.'
      ],
      ['m', false, false, false, 'm has the type Map, which the import cannot write exactly.'],
      ['tup', true, false, false, 'tup has the type Tuple, which the import cannot write exactly.'],
      ['v', false, false, false, 'v has the type Variant, which the import cannot write exactly.'],
      [
        'dyn',
        false,
        false,
        false,
        'dyn has the type Dynamic, which the import cannot write exactly.'
      ],
      ['pt', false, false, false, 'pt has the type Point, which the import cannot write exactly.'],
      ['js', false, false, false, 'js has the type JSON, which the import cannot write exactly.'],
      ['jt', false, false, false, 'jt has the type JSON, which the import cannot write exactly.']
    ]);
  });

  it('the review plans a row of NULLs or the TRUNCATE, both allowed; the batch sends FORMAT TabSeparated', () => {
    const insert = reviewStatementOf(ENGINE, ['id', 'a b'], 'insert');
    expect(insert).toBe('INSERT INTO `my db`.`hi\\`ts` (`id`, `a b`) VALUES (NULL, NULL)');
    expect(classOf(insert)).toMatchObject({ allowed: true, statementClass: 'dml' });
    const clear = reviewStatementOf(ENGINE, ['id'], 'drop-insert');
    expect(clear).toBe('TRUNCATE TABLE `my db`.`hi\\`ts`');
    expect(classOf(clear)).toMatchObject({
      allowed: true,
      statementClass: 'ddl',
      reviewReasons: ['truncate']
    });
    expect(() => reviewStatementOf(ENGINE, ['id'], 'upsert')).toThrow(CLICKHOUSE_UPSERT_TEXT);
    // The batch's statement names the same table and columns; the classifier refuses FORMAT, so
    // it is never the reviewed text.
    const batch = insertStatementOf(ENGINE, ['id', 'a b']);
    expect(batch).toBe('INSERT INTO `my db`.`hi\\`ts` (`id`, `a b`) FORMAT TabSeparated');
    expect(batch.replace(' FORMAT TabSeparated', '')).toBe(insert.replace(/ VALUES .*/, ''));
  });

  it("reads the row a server's parse error names, within the batch only", () => {
    expect(rowOfServerError('Cannot parse ... (at row 3)', 5)).toBe(2);
    expect(rowOfServerError('Cannot parse ... (at row 9)', 5)).toBeUndefined();
    expect(rowOfServerError('Cannot parse', 5)).toBeUndefined();
  });
});

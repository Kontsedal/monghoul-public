import { describe, expect, it } from 'bun:test';
import { clickhouseEditableSelect } from '@sidecar/providers/clickhouse/writes/clickhouseEditShape';

/**
 * Which ClickHouse reads the grid may edit: one SELECT of one table with plain columns and only
 * WHERE, ORDER BY, LIMIT and OFFSET after it.
 */

const DB = 'events';
const shape = (text: string) => clickhouseEditableSelect(text, DB);

describe('clickhouseEditableSelect', () => {
  it.each([
    ['SELECT * FROM hits', { database: 'events', table: 'hits', columns: '*' }],
    [
      'SELECT a, b FROM other.t WHERE a > 1 ORDER BY b DESC LIMIT 10 OFFSET 5',
      { database: 'other', table: 't', columns: ['a', 'b'] }
    ],
    [
      'select `a b`, "c""d" from `my db`.`t``x`;',
      { database: 'my db', table: 't`x', columns: ['a b', 'c"d'] }
    ],
    ["-- note\nSELECT * FROM hits WHERE a IN (1, 2) AND f(a) = 'x' LIMIT 3", { table: 'hits' }],
    ['SELECT * FROM hits LIMIT 5, 10', { table: 'hits' }]
  ] as const)('allows %p', (text, expected) => {
    expect(shape(text)).toMatchObject(expected);
  });

  it.each([
    'SELECT * FROM a JOIN b ON a.id = b.id',
    'SELECT * FROM hits ARRAY JOIN tags',
    'SELECT * FROM a UNION ALL SELECT * FROM b',
    'SELECT * FROM a INTERSECT SELECT * FROM b',
    'SELECT * FROM a EXCEPT SELECT * FROM b',
    'SELECT DISTINCT a FROM hits',
    'SELECT a FROM hits GROUP BY a',
    'SELECT a FROM hits GROUP BY a HAVING count() > 1',
    'SELECT * FROM hits FINAL',
    'SELECT * FROM hits SAMPLE 0.1',
    'SELECT * FROM hits PREWHERE a = 1',
    'SELECT * FROM hits LIMIT 1 BY a',
    'SELECT * FROM hits ORDER BY a WITH FILL',
    'WITH 1 AS x SELECT * FROM hits',
    'SELECT a AS b FROM hits',
    'SELECT a FROM hits AS h',
    'SELECT a + 1 FROM hits',
    'SELECT lower(a) FROM hits',
    'SELECT hits.a FROM hits',
    'SELECT *, a FROM hits',
    'SELECT * EXCEPT (a) FROM hits',
    "SELECT COLUMNS('x') FROM hits",
    'SELECT * FROM numbers(10)',
    'SELECT * FROM (SELECT 1)',
    'SELECT * FROM a, b',
    'SELECT * FROM hits WHERE a IN (SELECT id FROM t)',
    'SELECT * FROM hits WHERE (7 AS a) = 7',
    'SELECT * FROM hits SETTINGS max_threads = 1',
    'SELECT * FROM hits FORMAT JSON',
    "SELECT * FROM hits INTO OUTFILE 'x'",
    'SELECT 1; SELECT 2',
    "SELECT 'x",
    '',
    'INSERT INTO hits VALUES (1)'
  ])('refuses %p', (text) => {
    expect(shape(text)).toBeNull();
  });
});

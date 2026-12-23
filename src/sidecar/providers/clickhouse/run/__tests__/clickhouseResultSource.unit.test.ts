import { describe, expect, it } from 'bun:test';
import {
  clickhouseColumnSources,
  singleTableSource
} from '@sidecar/providers/clickhouse/run/clickhouseResultSource';

/**
 * A ClickHouse result's sources from the text that ran: only a plain read of one table in the map's
 * database names its columns; anything else names none, so a cell gets no link rather than a wrong
 * one.
 */

const DB = 'shop';

describe('a plain read of one table', () => {
  it('names the table and the columns, or every column for *', () => {
    expect(singleTableSource('SELECT * FROM `shop`.`events` LIMIT 100', DB)).toMatchObject({
      table: 'events',
      columns: '*'
    });
    expect(singleTableSource('select id, user_id from events where kind = 1;', DB)).toMatchObject({
      table: 'events',
      columns: ['id', 'user_id']
    });
    expect(
      singleTableSource(
        'SELECT DISTINCT "a""b", `c\\`d` FROM events FINAL PREWHERE x > 1 ORDER BY 1 LIMIT 5',
        DB
      )
    ).toMatchObject({ table: 'events', columns: ['a"b', 'c`d'], distinct: true });
    // A subquery inside a condition does not change the source.
    expect(
      singleTableSource(
        '-- note\nSELECT * FROM events WHERE user_id IN (SELECT id FROM users) GROUP BY user_id',
        DB
      )
    ).toMatchObject({ table: 'events', columns: '*' });
    // The grid's edit: a table of another database, and the tokens after the table.
    expect(singleTableSource('SELECT a FROM other.t WHERE a = 1', DB)).toBeNull();
    const other = singleTableSource('SELECT a FROM other.t WHERE a = 1', DB, { anyDatabase: true });
    expect(other).toMatchObject({ database: 'other', table: 't', distinct: false });
    expect(other?.tail.map((token) => token.text)).toEqual(['WHERE', 'a', '=', '1']);
  });

  it('names nothing for any other shape', () => {
    for (const text of [
      'SELECT id AS key FROM events',
      'SELECT id key FROM events',
      'SELECT e.id FROM events e',
      'SELECT * FROM events AS e',
      'SELECT * FROM events e',
      'SELECT * FROM events, users',
      'SELECT * FROM events JOIN users ON events.user_id = users.id',
      'SELECT * FROM events LEFT JOIN users USING (id)',
      'SELECT * FROM events ARRAY JOIN tags',
      'SELECT * FROM events UNION ALL SELECT * FROM events',
      'WITH 1 AS x SELECT * FROM events',
      'SELECT * FROM (SELECT * FROM events)',
      'SELECT * FROM numbers(10)',
      'SELECT toString(id) FROM events',
      'SELECT id + 1 FROM events',
      'SELECT * EXCEPT (id) FROM events',
      'SELECT count() FROM events',
      'SELECT * FROM other.events',
      'SELECT * FROM events; SELECT 1',
      'SELECT * FROM events GROUP BY id WITH TOTALS',
      'SELECT 1',
      "SELECT * FROM events WHERE x = 'open",
      // An alias at any depth can name a result column: both servers send 7 here.
      'SELECT user_id FROM events WHERE (7 AS user_id) = 7 LIMIT 3',
      'SELECT user_id FROM events WHERE user_id IN (SELECT 7 AS user_id)',
      'SELECT id FROM events WHERE id IN (WITH 1 AS x SELECT x)',
      'SELECT id FROM events WHERE id = (SELECT max(id) AS m FROM events)',
      // A setting or a format can change the output.
      'SELECT * FROM events SETTINGS output_format_json_quote_64bit_integers = 1',
      'SELECT * FROM events FORMAT CSV',
      ''
    ]) {
      expect(singleTableSource(text, DB)).toBeNull();
    }
  });

  it("maps each result column by name; a list must be the result's columns in order", () => {
    const columns = [
      { id: 'c0', name: 'id' },
      { id: 'c1', name: 'user_id' }
    ];
    expect(clickhouseColumnSources('SELECT * FROM events', DB, columns)).toEqual({
      c0: { collection: 'events', column: 'id' },
      c1: { collection: 'events', column: 'user_id' }
    });
    expect(clickhouseColumnSources('SELECT id, user_id FROM events', DB, columns)).toEqual({
      c0: { collection: 'events', column: 'id' },
      c1: { collection: 'events', column: 'user_id' }
    });
    expect(clickhouseColumnSources('SELECT user_id, id FROM events', DB, columns)).toEqual({});
    expect(clickhouseColumnSources('SELECT id AS x FROM events', DB, columns)).toEqual({});
    // A name the result holds two times names neither.
    expect(
      clickhouseColumnSources('SELECT id, id FROM events', DB, [
        { id: 'c0', name: 'id' },
        { id: 'c1', name: 'id' }
      ])
    ).toEqual({});
  });
});

import { describe, expect, it } from 'bun:test';
import {
  clickhouseNamedTargets,
  clickhouseServerWideRead
} from '@sidecar/providers/clickhouse/statements/clickhouseScope';

/**
 * The databases a ClickHouse statement names, for MCP's database allowlist: each form that names
 * another database, and no database for the ordinary reads that only look like one.
 */

const databasesOf = (text: string) => clickhouseNamedTargets(text)?.databases;

describe('the databases a ClickHouse statement names', () => {
  it('names db.table after FROM and JOIN, plain or quoted, and in a subquery', () => {
    expect(
      clickhouseNamedTargets(
        'SELECT e.user_id FROM monghoul_ch_test.events AS e JOIN `other db`.`users` u ON e.user_id = u.id'
      )
    ).toEqual({ databases: ['monghoul_ch_test', 'other db'], tableFunctions: [] });
    expect(databasesOf('SELECT * FROM events WHERE x IN (SELECT y FROM b.t)')).toEqual(['b']);
    expect(databasesOf('SELECT * FROM (SELECT * FROM b.t) AS s')).toEqual(['b']);
  });

  it('names the forms the review found', () => {
    const cases: [string, string[]][] = [
      ['SELECT * FROM events, other_db.secrets', ['other_db']],
      ['SELECT * FROM events AS e, other_db.secrets AS s WHERE e.id = s.id', ['other_db']],
      ['SHOW TABLES FROM other_db', ['other_db']],
      ['SHOW TABLES IN other_db', ['other_db']],
      ['SHOW COLUMNS FROM t FROM other_db', ['other_db']],
      ['SHOW CREATE TABLE other_db.t', ['other_db']],
      ['DESCRIBE TABLE other_db.t', ['other_db']],
      ['DESC other_db.t', ['other_db']],
      ['EXISTS TABLE other_db.t', ['other_db']],
      ['CHECK TABLE other_db.t', ['other_db']],
      ['SELECT * FROM events WHERE id IN other_db.t', ['other_db']],
      ["SELECT joinGet('other_db.j', 'v', toUInt32(1))", ['other_db']],
      ["SELECT dictGet('other_db.d', 'name', toUInt64(7))", ['other_db']],
      // An operator IN in the first argument of a function-form IN.
      ['SELECT in(1 IN other_db.t, (0, 1))', ['other_db']],
      ['SELECT in(1 IN (other_db.t), (0, 1))', ['other_db']],
      ['SELECT notIn(1 NOT IN other_db.t, (0, 1))', ['other_db']],
      ['SELECT globalIn(1 GLOBAL IN other_db.t, (0, 1))', ['other_db']],
      ['SELECT arrayMap(x -> in(x IN other_db.t, (0, 1)), [1])', ['other_db']],
      // A DROP list and a subquery after any word.
      ['DROP TABLE ok.a, other_db.b', ['ok', 'other_db']],
      ['SELECT DISTINCT (SELECT max(n) FROM other_db.t)', ['other_db']],
      ['SELECT 1 FROM ok.t LIMIT (SELECT count() FROM other_db.t)', ['ok', 'other_db']],
      ['SELECT 1 FROM ok.t LIMIT 1 OFFSET (SELECT count() FROM other_db.t)', ['ok', 'other_db']],
      ['SELECT INTERVAL (SELECT max(n) FROM other_db.t) DAY', ['other_db']],
      // The write forms.
      ['UPDATE other_db.t SET a = 1 WHERE id = 2', ['other_db']],
      ['DROP DICTIONARY IF EXISTS other_db.d', ['other_db']],
      ['RENAME DICTIONARY other_db.a TO other_db.b', ['other_db']]
    ];
    for (const [text, databases] of cases) {
      expect({ text, databases: databasesOf(text) }).toEqual({ text, databases });
    }
  });

  it('names no database for a column qualified by its table, inside a call or an ARRAY JOIN', () => {
    for (const text of [
      'SELECT EXTRACT(YEAR FROM e.ts) FROM events AS e',
      "SELECT trim(BOTH ' ' FROM u.name) FROM users AS u",
      'SELECT e.id, tag FROM events AS e ARRAY JOIN e.tags AS tag',
      'SELECT e.id FROM events AS e LEFT ARRAY JOIN e.tags AS tag',
      'SELECT t.c FROM t WHERE t.c > 1',
      "SELECT dictGet('names', 'name', toUInt64(7))",
      'SHOW COLUMNS FROM events',
      'SHOW TABLES'
    ]) {
      expect({ text, databases: databasesOf(text) }).toEqual({ text, databases: [] });
    }
  });

  it('names the tables of comma joins and IN forms, and keeps the reads near them', () => {
    const named = (text: string) => clickhouseNamedTargets(text);
    // A comma join after JOIN ... ON is a table's place.
    expect(
      named(
        'SELECT * FROM t.events AS e JOIN t.events AS f ON e.user_id = f.user_id, other.ids'
      )?.databases.sort()
    ).toEqual(['other', 't']);
    // The function form of IN names its table second.
    expect(named('SELECT in(1, other.ids)')?.databases).toEqual(['other']);
    expect(named('SELECT globalNotIn(tuple(1, 2), other.ids)')?.databases).toEqual(['other']);
    expect(named('SELECT * FROM t WHERE x IN other.ids')?.databases).toEqual(['other']);
    // The operator form with a list reads no table.
    expect(named('SELECT * FROM t WHERE x IN (1, 2)')?.databases).toEqual([]);
    expect(named('SELECT * FROM t AS a WHERE a.x IN (a.y, a.z)')?.databases).toEqual([]);
    // A quoted dictionary function, and a computed dictionary name, which is refused.
    expect(named(`SELECT "dictGet"('other.d', 'name', toUInt64(1))`)?.databases).toEqual(['other']);
    expect(named("SELECT dictGet(concat('other', '.d'), 'name', toUInt64(1))")).toEqual({
      databases: [],
      tableFunctions: ['dictGet']
    });
    // A table after TABLE and INTO.
    expect(named('EXISTS TABLE other.t')?.databases).toEqual(['other']);
    expect(named('INSERT INTO other.ids SELECT 1')?.databases).toEqual(['other']);
    // The JOIN's condition and an ARRAY JOIN's arrays name no database.
    expect(
      named(
        'SELECT * FROM events AS e JOIN users AS u ON e.user_id = u.id ARRAY JOIN e.tags, e.more'
      )?.databases
    ).toEqual([]);
  });

  it('names each table function but the ones that read no table', () => {
    expect(
      clickhouseNamedTargets(
        "SELECT * FROM remote('h', db, t) JOIN merge('db', '^t') m USING id CROSS JOIN numbers(3)"
      )
    ).toEqual({ databases: [], tableFunctions: ['remote', 'merge'] });
  });

  it('a plain table names no database; a text that does not read is unknown', () => {
    expect(clickhouseNamedTargets('SELECT count() FROM events')).toEqual({
      databases: [],
      tableFunctions: []
    });
    expect(clickhouseNamedTargets("SELECT 'x FROM other.t")).toBeNull();
  });
});

describe('table names after IN and the DDL forms the classifier allows', () => {
  it('a table in brackets after the operator IN, NOT IN and GLOBAL IN', () => {
    const cases: [string, string[]][] = [
      [
        "SELECT count() FROM monghoul_ch_test.users WHERE (1, 'x') NOT IN (monghoul_ch_other.notes)",
        ['monghoul_ch_test', 'monghoul_ch_other']
      ],
      ['SELECT 1 IN (monghoul_ch_other.notes)', ['monghoul_ch_other']],
      ['SELECT * FROM t WHERE id GLOBAL IN (`other db`.`t`)', ['other db']],
      ['SELECT * FROM t WHERE id GLOBAL NOT IN (o.t)', ['o']]
    ];
    for (const [text, databases] of cases) {
      expect({ text, databases: databasesOf(text) }).toEqual({ text, databases });
    }
    // A list of values or a plain table in brackets names no database.
    expect(databasesOf('SELECT * FROM t WHERE id IN (1, 2, 3)')).toEqual([]);
    expect(databasesOf('SELECT * FROM t WHERE id IN (other_t)')).toEqual([]);
    expect(databasesOf('SELECT * FROM t WHERE (a, b) IN ((1, 2), (3, 4))')).toEqual([]);
  });

  it('the DDL forms the classifier allows', () => {
    const cases: [string, string[]][] = [
      ['DROP DATABASE other', ['other']],
      ['DROP DATABASE IF EXISTS other', ['other']],
      ['DROP TABLE IF EXISTS other.t', ['other']],
      ['DROP VIEW other.v', ['other']],
      ['DROP DICTIONARY IF EXISTS other.d', ['other']],
      ['TRUNCATE other.t', ['other']],
      ['TRUNCATE TABLE IF EXISTS other.t', ['other']],
      ['CREATE TABLE IF NOT EXISTS other.t (a UInt8) ENGINE = Memory', ['other']],
      ['CREATE VIEW other.v AS SELECT 1', ['other']],
      ['CREATE DATABASE other', ['other']],
      ['RENAME TABLE shop.a TO other.b', ['shop', 'other']],
      ['EXCHANGE TABLES shop.a AND other.b', ['shop', 'other']],
      ['CREATE MATERIALIZED VIEW shop.mv TO other.t AS SELECT 1', ['shop', 'other']]
    ];
    for (const [text, databases] of cases) {
      expect({ text, databases: databasesOf(text) }).toEqual({ text, databases });
    }
    // AND in a condition is no table's place.
    expect(databasesOf('SELECT * FROM t WHERE a = 1 AND b = 2')).toEqual([]);
  });
});

describe('the forms of the UI review', () => {
  it('a table in more than one pair of brackets, after IN and in the function-form in', () => {
    const cases: [string, string[]][] = [
      [
        "SELECT count() FROM monghoul_ch_test.users WHERE (1, 'x') NOT IN ((monghoul_ch_other.notes))",
        ['monghoul_ch_test', 'monghoul_ch_other']
      ],
      ["SELECT in((1, 'x'), (monghoul_ch_other.notes))", ['monghoul_ch_other']],
      ['SELECT notIn(1, (((o.t))))', ['o']],
      ['SELECT * FROM t WHERE id IN (((o.t)))', ['o']]
    ];
    for (const [text, databases] of cases) {
      expect({ text, databases: databasesOf(text) }).toEqual({ text, databases });
    }
    // A list, a tuple and a subquery in brackets are no table.
    expect(databasesOf('SELECT * FROM t AS a WHERE a.x IN ((a.y, a.z))')).toEqual([]);
    expect(databasesOf('SELECT * FROM t WHERE (a, b) IN (((1, 2)))')).toEqual([]);
    expect(databasesOf('SELECT * FROM t WHERE x IN ((SELECT y FROM u))')).toEqual([]);
  });

  it('the operator IN inside a call or a lambda', () => {
    const cases: [string, string[]][] = [
      [
        "SELECT count() FROM monghoul_ch_test.users WHERE if((1, 'x') IN monghoul_ch_other.notes, 1, 1)",
        ['monghoul_ch_test', 'monghoul_ch_other']
      ],
      ["SELECT toString((1, 'x') IN (monghoul_ch_other.notes))", ['monghoul_ch_other']],
      ["SELECT arrayMap(x -> (x, 'x') IN monghoul_ch_other.notes, [1])", ['monghoul_ch_other']],
      ['SELECT tuple(1 NOT IN ((o.t)))', ['o']],
      ['SELECT toString(1 GLOBAL IN o.t)', ['o']]
    ];
    for (const [text, databases] of cases) {
      expect({ text, databases: databasesOf(text) }).toEqual({ text, databases });
    }
    // A list of values inside a call names none; a call's own FROM stays skipped.
    expect(databasesOf('SELECT if(x IN (1, 2), 1, 0) FROM t')).toEqual([]);
    expect(databasesOf('SELECT extract(year FROM d) FROM t')).toEqual([]);
  });

  it('a call after the operator IN is a plain function, not a table function', () => {
    const cases = [
      'SELECT 1 IN tuple(1, 2)',
      'SELECT x IN range(10) FROM t',
      'SELECT * FROM t WHERE x NOT IN array(1, 2)',
      'SELECT * FROM t WHERE x GLOBAL IN arrayMap(y -> y, [1, 2])'
    ];
    for (const text of cases) {
      expect({ text, named: clickhouseNamedTargets(text) }).toEqual({
        text,
        named: { databases: [], tableFunctions: [] }
      });
    }
    // A subquery in the call's arguments still names its database.
    expect(databasesOf('SELECT 1 IN arrayJoin((SELECT groupArray(y) FROM other.t))')).toEqual([
      'other'
    ]);
    // The table after IN, and a table function in a FROM, keep their reading.
    expect(databasesOf('SELECT 1 IN other.t')).toEqual(['other']);
    expect(clickhouseNamedTargets("SELECT * FROM remote('h', db, t)")?.tableFunctions).toEqual([
      'remote'
    ]);
  });

  it("CREATE's AS source, every RENAME pair and RENAME DATABASE's new name", () => {
    const cases: [string, string[]][] = [
      [
        'CREATE TABLE monghoul_ch_test.t AS monghoul_ch_other.notes',
        ['monghoul_ch_test', 'monghoul_ch_other']
      ],
      [
        'RENAME TABLE monghoul_ch_test.a TO monghoul_ch_test.b, monghoul_ch_other.c TO monghoul_ch_test.d',
        ['monghoul_ch_test', 'monghoul_ch_other']
      ],
      [
        'RENAME DATABASE monghoul_ch_test TO monghoul_ch_other',
        ['monghoul_ch_test', 'monghoul_ch_other']
      ],
      ['CREATE VIEW shop.v AS SELECT x AS y FROM shop.t', ['shop']],
      ["CREATE TABLE shop.t AS remote('h', o.t)", ['shop']]
    ];
    for (const [text, databases] of cases) {
      expect({ text, databases: databasesOf(text) }).toEqual({ text, databases });
    }
    expect(
      clickhouseNamedTargets("CREATE TABLE shop.t AS remote('h', o.t)")?.tableFunctions
    ).toEqual(['remote']);
  });

  it('counts a table engine that names another table as a table function', () => {
    const functionsOf = (text: string) => clickhouseNamedTargets(text)?.tableFunctions;
    expect(
      functionsOf('CREATE TABLE ok.b (n Int32) ENGINE = Buffer(other, t, 1, 0, 0, 1, 1, 1, 1)')
    ).toEqual(['Buffer']);
    expect(functionsOf("CREATE TABLE ok.m (n Int32) ENGINE = Merge(other, '^t$')")).toEqual([
      'Merge'
    ]);
    expect(
      functionsOf('CREATE TABLE ok.d (n Int32) ENGINE = Distributed(default, other, t)')
    ).toEqual(['Distributed']);
    expect(functionsOf('CREATE TABLE ok.x (n Int32) ENGINE = Dictionary(other.dict)')).toEqual([
      'Dictionary'
    ]);
    // An engine that keeps its own data names nothing.
    for (const engine of [
      'MergeTree ORDER BY n',
      'ReplicatedReplacingMergeTree ORDER BY n',
      'ReplicatedMergeTree() ORDER BY n',
      'Memory',
      'Log'
    ]) {
      expect(functionsOf(`CREATE TABLE ok.t (n Int32) ENGINE = ${engine}`)).toEqual([]);
    }
  });

  it('reads the engine with no `=`, and a Keeper path, as a table function', () => {
    const functionsOf = (text: string) => clickhouseNamedTargets(text)?.tableFunctions;
    expect(
      functionsOf('CREATE TABLE ok.b (n Int32) ENGINE Buffer(other, t, 1, 0, 0, 1, 1, 1, 1)')
    ).toEqual(['Buffer']);
    expect(functionsOf("CREATE TABLE ok.m (n Int32) ENGINE Merge(other, '^t$')")).toEqual([
      'Merge'
    ]);
    expect(
      functionsOf('CREATE TABLE ok.d (n Int32) ENGINE Distributed(default, other, t)')
    ).toEqual(['Distributed']);
    // A Keeper path can name another database's table: the new table becomes its replica.
    expect(
      functionsOf(
        "CREATE TABLE ok.r (n Int32) ENGINE = ReplicatedMergeTree('/clickhouse/tables/other/t', 'r1') ORDER BY n"
      )
    ).toEqual(['ReplicatedMergeTree']);
    expect(functionsOf('CREATE TABLE ok.t (n Int32) ENGINE MergeTree ORDER BY n')).toEqual([]);
    // A database's own engine names no table.
    expect(functionsOf('CREATE DATABASE ok ENGINE = Atomic')).toEqual([]);
  });
});

describe('a read of the queries of every database', () => {
  it('names system.processes, plain or quoted, and SHOW PROCESSLIST', () => {
    for (const text of [
      'SELECT query FROM system.processes',
      'SELECT * FROM `system`.`processes`',
      'SELECT * FROM "system"."processes" WHERE 1',
      'SELECT count() FROM events WHERE user IN (SELECT user FROM system.processes)',
      'select * from system.processes'
    ]) {
      expect({ text, read: clickhouseServerWideRead(text, 'app') }).toEqual({
        text,
        read: 'system.processes'
      });
    }
    // The query logs, plain, quoted, and as a plain name in the system database.
    for (const table of ['query_log', 'query_thread_log', 'text_log']) {
      expect(clickhouseServerWideRead(`SELECT query FROM system.${table}`, 'app')).toBe(
        `system.${table}`
      );
      expect(clickhouseServerWideRead(`SELECT 1 FROM \`system\`.\`${table}\``, 'app')).toBe(
        `system.${table}`
      );
      expect(clickhouseServerWideRead(`SELECT 1 FROM ${table}`, 'system')).toBe(`system.${table}`);
      expect(clickhouseServerWideRead(`SELECT 1 FROM ${table}`, 'app')).toBeNull();
    }
    expect(clickhouseServerWideRead('SHOW PROCESSLIST', 'app')).toBe('SHOW PROCESSLIST');
    expect(clickhouseServerWideRead('show processlist', 'app')).toBe('SHOW PROCESSLIST');
  });

  it('reads a plain processes as the system table only when the database is system', () => {
    expect(clickhouseServerWideRead('SELECT * FROM processes', 'system')).toBe('system.processes');
    expect(clickhouseServerWideRead('SELECT * FROM processes', 'app')).toBeNull();
    // A table of that name in another database is not the system table.
    expect(clickhouseServerWideRead('SELECT * FROM app.processes', 'system')).toBeNull();
  });

  it('names nothing for other system tables, a string or a comment', () => {
    for (const text of [
      'SELECT * FROM system.tables',
      "SELECT 'system.processes' AS a",
      'SELECT 1 -- system.processes',
      'SHOW TABLES',
      'SELECT * FROM SYSTEM.processes'
    ]) {
      expect({ text, read: clickhouseServerWideRead(text, 'app') }).toEqual({ text, read: null });
    }
  });
});

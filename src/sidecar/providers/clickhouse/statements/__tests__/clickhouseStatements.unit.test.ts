import { describe, expect, it } from 'bun:test';
import { CLICKHOUSE_EXPLAIN_PREFIX } from '@shared/providers/clickhouse/clickhousePlan';
import { WRITE_NOT_AVAILABLE_TEXT } from '@shared/providers/sql/sqlAnalysis';
import { clickhouseSqlAdapter } from '@sidecar/providers/clickhouse/run/clickhouseSqlAdapter';
import { classifyClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseClassify';
import {
  analyzeClickhouseSql,
  CLICKHOUSE_EXPLAIN_NOT_AVAILABLE_TEXT,
  planClickhouseRun,
  selectClickhouseStatement
} from '@sidecar/providers/clickhouse/statements/clickhouseStatements';
import { lexClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseTokens';
import {
  SqlSelectionError,
  StatementNotSupportedError
} from '@sidecar/providers/providerUnavailable';

/**
 * ClickHouse's tokenizer, its statement classes, the statement at the caret or the selection, the
 * editor's analysis and the plan's refusals.
 */

const caret = (at: number) => ({ selectionStart: at, selectionEnd: at, cursorOffset: at });
const statementsOf = (text: string) => {
  const analysis = analyzeClickhouseSql({ text, requestRevision: 1, ...caret(0) }, true);
  return analysis.statements.map((s) => text.slice(s.startUtf16, s.endUtf16));
};
const classOf = (text: string) => {
  const lexed = lexClickhouse(text);
  if (!lexed.ok) throw new Error(lexed.message);
  return classifyClickhouse(lexed.tokens);
};

describe('the tokenizer splits at real semicolons only', () => {
  it.each([
    ["SELECT 'a;b'; SELECT 2", ["SELECT 'a;b'", 'SELECT 2']],
    ["SELECT 'it\\'s;'; SELECT 2", ["SELECT 'it\\'s;'", 'SELECT 2']],
    ["SELECT 'it''s;'; SELECT 2", ["SELECT 'it''s;'", 'SELECT 2']],
    ['SELECT "a;b" FROM t; SELECT 2', ['SELECT "a;b" FROM t', 'SELECT 2']],
    ['SELECT `a;b` FROM t; SELECT 2', ['SELECT `a;b` FROM t', 'SELECT 2']],
    // A comment after a statement's last token is the statement's own.
    ['SELECT 1 -- c;d\n; SELECT 2', ['SELECT 1 -- c;d', 'SELECT 2']],
    ['SELECT 1 # c;d\n; SELECT 2', ['SELECT 1 # c;d', 'SELECT 2']],
    // A lone CR stays inside a line comment, as in ClickHouse.
    ["SELECT 1 -- a\r'; SELECT 2\n; SELECT 3", ["SELECT 1 -- a\r'; SELECT 2", 'SELECT 3']],
    // `$` continues a name and starts one: no `$tag$` string hides the semicolon.
    ['SELECT 1 AS s$x$; SELECT 2 -- $x$', ['SELECT 1 AS s$x$', 'SELECT 2 -- $x$']],
    ['SELECT $x$a$x; SELECT 2', ['SELECT $x$a$x', 'SELECT 2']],
    ['SELECT /* ; */ 1; SELECT 2', ['SELECT /* ; */ 1', 'SELECT 2']],
    ['SELECT /* a /* ; */ ; */ 1; SELECT 2', ['SELECT /* a /* ; */ ; */ 1', 'SELECT 2']],
    ['SELECT $$a;b$$; SELECT 2', ['SELECT $$a;b$$', 'SELECT 2']],
    ['SELECT $x$a;$$;b$x$; SELECT 2', ['SELECT $x$a;$$;b$x$', 'SELECT 2']],
    ['  -- lead\nSELECT 1 /* tail */ ;;; SELECT 2;  ', ['SELECT 1 /* tail */', 'SELECT 2']]
  ])('%p', (text, expected) => {
    expect(statementsOf(text)).toEqual(expected);
  });

  it('keeps UTF-16 offsets across a surrogate pair', () => {
    const text = "SELECT '😀;'; SELECT 2";
    const analysis = analyzeClickhouseSql({ text, requestRevision: 1, ...caret(0) });
    expect(analysis.statements.map((s) => [s.startUtf16, s.endUtf16])).toEqual([
      [0, 12],
      [14, 22]
    ]);
  });

  it('marks a string, a quoted name, a comment or a $$ string with no end', () => {
    for (const [text, message, at] of [
      ["SELECT 1;\nSELECT 'abc\nFROM t", 'The string has no closing quote.', 17],
      ['SELECT "abc', 'The quoted name has no closing quote.', 7],
      ['SELECT `abc', 'The quoted name has no closing backtick.', 7],
      ['SELECT 1 /* a /* b */', 'The comment has no end.', 9]
    ] as const) {
      const analysis = analyzeClickhouseSql({ text, requestRevision: 1, ...caret(0) });
      expect(analysis.statements).toEqual([]);
      expect(analysis.diagnostics).toEqual([
        {
          message,
          startUtf16: at,
          endUtf16: text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at)
        }
      ]);
      expect(analysis.selection).toMatchObject({ state: 'refused', reasonCode: 'PARSE_ERROR' });
    }
  });

  it('reads a query parameter, and a map literal is not one', () => {
    const lexed = lexClickhouse("SELECT {id: UInt32}, {'a': 1}");
    expect(
      lexed.ok && lexed.tokens.filter((t) => t.kind === 'parameter').map((t) => t.text)
    ).toEqual(['{id: UInt32}']);
  });

  it('never splits inside a quoted part (property cases)', () => {
    // A seeded generator: the same statements on every run.
    let seed = 0x5eed;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const parts = [
      () => `'${['a;b', "it''s;", "x\\';y", ';'][next(4)]}'`,
      () => `"${['c;d', 'e""f;'][next(2)]}"`,
      () => `\`${['g;h', 'i``;j'][next(2)]}\``,
      () => `/* ${['; /* ; */ ;', '*;'][next(2)]} */`,
      () => {
        const tag = ['', 'q'][next(2)];
        return `$${tag}$k;l$${tag}$`;
      },
      () => ['col', 'f(1, 2)', '3.5e-2', '{m: 1}', 'x = y'][next(5)]!
    ];
    for (let run = 0; run < 300; run++) {
      const statements: string[] = [];
      const count = 1 + next(4);
      for (let s = 0; s < count; s++) {
        const words = ['SELECT'];
        for (let w = 0; w < 1 + next(5); w++) {
          words.push(parts[next(parts.length)]!());
        }
        // A statement's range ends at its last token, so a comment is never last.
        words.push('end');
        statements.push(words.join(' '));
      }
      const text = statements.join(' ;\n');
      expect(statementsOf(text)).toEqual(statements);
    }
  });
});

describe('the statement at the caret or the selection', () => {
  const text = 'SELECT 1;\nSELECT 2;\n\nSELECT 3';

  it('takes the statement under the caret, after its semicolon, or the next one', () => {
    const at = (offset: number) => {
      const picked = selectClickhouseStatement(text, caret(offset));
      return picked.state === 'statement'
        ? text.slice(picked.statement.startUtf16, picked.statement.endUtf16)
        : picked;
    };
    expect(at(3)).toBe('SELECT 1');
    expect(at(9)).toBe('SELECT 1');
    expect(at(12)).toBe('SELECT 2');
    expect(at(20)).toBe('SELECT 3');
    expect(at(text.length)).toBe('SELECT 3');
  });

  it('takes the selection whole, and refuses two statements or none in it', () => {
    const pick = (start: number, end: number) =>
      selectClickhouseStatement(text, {
        selectionStart: start,
        selectionEnd: end,
        cursorOffset: end
      });
    expect(pick(10, 18)).toMatchObject({
      state: 'statement',
      statement: { startUtf16: 10, endUtf16: 18 }
    });
    expect(pick(0, 18)).toEqual({ state: 'refused', reasonCode: 'MULTIPLE_STATEMENTS' });
    expect(pick(19, 21)).toEqual({ state: 'refused', reasonCode: 'EMPTY_QUERY' });
  });

  it('runs a selection when the text elsewhere has an unclosed string', () => {
    const broken = "SELECT 1; SELECT 'x";
    expect(
      selectClickhouseStatement(broken, { selectionStart: 0, selectionEnd: 8, cursorOffset: 8 })
    ).toMatchObject({ state: 'statement', classification: { command: 'SELECT' } });
    expect(selectClickhouseStatement(broken, caret(3))).toMatchObject({
      state: 'refused',
      reasonCode: 'PARSE_ERROR'
    });
  });

  it("takes the statement whose trailing comment holds the caret, as PostgreSQL's ranges do", () => {
    const text = 'SELECT 1 /* note */; SELECT 2';
    const picked = selectClickhouseStatement(text, caret(13));
    expect(picked).toMatchObject({
      state: 'statement',
      statement: { startUtf16: 0, endUtf16: 19 }
    });
  });

  it('refuses a text of comments only', () => {
    expect(selectClickhouseStatement('-- a\n/* b */', caret(0))).toEqual({
      state: 'refused',
      reasonCode: 'EMPTY_QUERY'
    });
  });
});

describe('the classes of the plan', () => {
  it.each([
    ['SELECT 1', 'SELECT'],
    ['with x AS (SELECT 1) SELECT * FROM x', 'SELECT'],
    ['(SELECT 1) UNION ALL (SELECT 2)', 'SELECT'],
    ['SHOW TABLES', 'SHOW'],
    ['DESC t', 'DESCRIBE'],
    ['DESCRIBE TABLE t', 'DESCRIBE'],
    ['EXISTS TABLE t', 'EXISTS'],
    ['EXPLAIN PIPELINE SELECT 1', 'EXPLAIN'],
    ['CHECK TABLE t', 'CHECK TABLE'],
    ['SELECT format, settings FROM t ORDER BY format DESC', 'SELECT'],
    ['SELECT x AS format FROM t', 'SELECT'],
    ["SELECT * FROM file('a;b', 'CSV')", 'SELECT'],
    ['SELECT $x$a$x', 'SELECT']
  ])('%p is a read', (text, command) => {
    expect(classOf(text)).toEqual({
      command,
      statementClass: 'read',
      allowed: true,
      requiresDestructiveReview: false
    });
  });

  it.each([
    ['INSERT INTO t VALUES (1)', 'INSERT', 'dml', false],
    ['INSERT INTO db.t (a, b) SELECT 1, 2', 'INSERT', 'dml', false],
    ['INSERT INTO TABLE format WITH 1 AS x SELECT x', 'INSERT', 'dml', false],
    ['DELETE FROM t WHERE id = 1', 'DELETE', 'dml', false],
    ['DELETE FROM t WHERE 1 = 1', 'DELETE', 'dml', true],
    ['DELETE FROM t WHERE true', 'DELETE', 'dml', true],
    ['ALTER TABLE t UPDATE a = 1, b = 2 WHERE c > 0', 'ALTER TABLE UPDATE', 'dml', true],
    ['ALTER TABLE db.t DELETE WHERE c > 0', 'ALTER TABLE DELETE', 'dml', true],
    [
      'ALTER TABLE t ADD COLUMN x Decimal(10, 2), RENAME COLUMN a TO b',
      'ALTER TABLE',
      'ddl',
      false
    ],
    ["ALTER TABLE t MODIFY COLUMN x String, COMMENT COLUMN x 'c'", 'ALTER TABLE', 'ddl', true],
    ['ALTER TABLE t DROP COLUMN x', 'ALTER TABLE', 'ddl', true],
    ['TRUNCATE TABLE IF EXISTS t', 'TRUNCATE', 'ddl', true],
    ['TRUNCATE t', 'TRUNCATE', 'ddl', true],
    [
      'CREATE TABLE t (a UInt8) ENGINE = MergeTree ORDER BY a SETTINGS index_granularity = 8192',
      'CREATE TABLE',
      'ddl',
      false
    ],
    ['CREATE VIEW v AS SELECT 1', 'CREATE VIEW', 'ddl', false],
    ['CREATE OR REPLACE VIEW v AS SELECT 1', 'CREATE VIEW', 'ddl', true],
    ['CREATE MATERIALIZED VIEW m TO t AS SELECT 1', 'CREATE MATERIALIZED VIEW', 'ddl', false],
    ['CREATE DATABASE IF NOT EXISTS d', 'CREATE DATABASE', 'ddl', false],
    ['DROP TABLE IF EXISTS t', 'DROP TABLE', 'ddl', true],
    ['DROP VIEW v', 'DROP VIEW', 'ddl', true],
    ['DROP DATABASE d', 'DROP DATABASE', 'ddl', true],
    ['RENAME TABLE a TO b', 'RENAME TABLE', 'ddl', false],
    ['EXCHANGE TABLES a AND b', 'EXCHANGE TABLES', 'ddl', true],
    ['OPTIMIZE TABLE t FINAL', 'OPTIMIZE TABLE', 'ddl', false],
    ['WITH 1 AS x INSERT INTO t SELECT x', 'INSERT', 'dml', false],
    ['INSERT INTO outfile VALUES (1)', 'INSERT', 'dml', false],
    [
      'CREATE VIEW v AS SELECT * FROM a JOIN b AS cluster ON cluster.x = b.x',
      'CREATE VIEW',
      'ddl',
      false
    ],
    ['OPTIMIZE TABLE t FINAL DEDUPLICATE', 'OPTIMIZE TABLE', 'ddl', true]
  ] as const)('%p is a write', (text, command, statementClass, destructive) => {
    expect(classOf(text)).toMatchObject({
      command,
      statementClass,
      allowed: true,
      requiresDestructiveReview: destructive
    });
  });

  // Why each write needs the review, for the confirm's list, including DROP DICTIONARY, RENAME
  // DICTIONARY and DATABASE, and the lightweight UPDATE.
  it.each([
    ['INSERT INTO t VALUES (1)', 'INSERT', []],
    ['DELETE FROM t WHERE id = 1', 'DELETE', []],
    ['DELETE FROM t WHERE 1 = 1', 'DELETE', ['no-where']],
    ['ALTER TABLE t UPDATE a = 1 WHERE c > 0', 'ALTER TABLE UPDATE', ['mutation']],
    ['ALTER TABLE t DELETE WHERE c > 0', 'ALTER TABLE DELETE', ['mutation']],
    ['ALTER TABLE t DROP COLUMN x, ADD COLUMN y UInt8', 'ALTER TABLE', ['drop-column']],
    ['ALTER TABLE t ADD COLUMN y UInt8', 'ALTER TABLE', []],
    // A MODIFY COLUMN that can lose data.
    ['ALTER TABLE t MODIFY COLUMN x Int8', 'ALTER TABLE', ['modify-column']],
    [
      'ALTER TABLE t MODIFY COLUMN v String TTL d + INTERVAL 1 SECOND',
      'ALTER TABLE',
      ['modify-column']
    ],
    ["ALTER TABLE t MODIFY COLUMN v String ALIAS 'gone'", 'ALTER TABLE', ['modify-column']],
    ['ALTER TABLE t MODIFY COLUMN IF EXISTS x Int8', 'ALTER TABLE', ['modify-column']],
    ["ALTER TABLE t MODIFY COLUMN x COMMENT 'c'", 'ALTER TABLE', []],
    ['ALTER TABLE t MODIFY COLUMN x CODEC(ZSTD)', 'ALTER TABLE', []],
    ['ALTER TABLE t MODIFY COLUMN x DEFAULT 0', 'ALTER TABLE', []],
    ['ALTER TABLE t MODIFY COLUMN x REMOVE TTL', 'ALTER TABLE', []],
    // A TTL after a safe first word.
    [
      "ALTER TABLE t MODIFY COLUMN v DEFAULT 'x' TTL d + INTERVAL 1 DAY",
      'ALTER TABLE',
      ['modify-column']
    ],
    [
      'ALTER TABLE t MODIFY COLUMN w CODEC(ZSTD) TTL d + INTERVAL 1 SECOND',
      'ALTER TABLE',
      ['modify-column']
    ],
    ["ALTER TABLE t MODIFY COLUMN x DEFAULT 0 COMMENT 'TTL'", 'ALTER TABLE', []],
    ['TRUNCATE TABLE t', 'TRUNCATE', ['truncate']],
    ['CREATE OR REPLACE TABLE t (a UInt8) ENGINE = Memory', 'CREATE TABLE', ['or-replace']],
    ['DROP TABLE t', 'DROP TABLE', ['drop']],
    ['DROP DATABASE d', 'DROP DATABASE', ['drop']],
    ['DROP DICTIONARY IF EXISTS db.d', 'DROP DICTIONARY', ['drop']],
    ['RENAME DICTIONARY db.a TO db.b', 'RENAME DICTIONARY', []],
    ['RENAME DATABASE a TO b', 'RENAME DATABASE', []],
    ['EXCHANGE TABLES a AND b', 'EXCHANGE TABLES', ['exchange']],
    ['OPTIMIZE TABLE t FINAL DEDUPLICATE', 'OPTIMIZE TABLE', ['deduplicate']],
    ['UPDATE db.t SET a = 1 WHERE id = 2', 'UPDATE', []],
    ['UPDATE t SET a = 1, b = 2 WHERE true', 'UPDATE', ['no-where']],
    // A WHERE that names no column or compares a column with itself: every row.
    ['DELETE FROM t WHERE toUInt8(1)', 'DELETE', ['no-where']],
    ['DELETE FROM t WHERE now() > 0', 'DELETE', ['no-where']],
    ['DELETE FROM t WHERE n = n', 'DELETE', ['no-where']],
    ['DELETE FROM t WHERE n >= n', 'DELETE', ['no-where']],
    ['DELETE FROM t WHERE (n = n)', 'DELETE', ['no-where']],
    ['DELETE FROM t WHERE id = 5 OR n = n', 'DELETE', ['no-where']],
    ['DELETE FROM t WHERE n = n AND toUInt8(1)', 'DELETE', ['no-where']],
    ['DELETE FROM t WHERE (id = 5 OR lower(s) = lower(s)) AND 1', 'DELETE', ['no-where']],
    ['UPDATE t SET a = 1 WHERE a + 1 = a + 1', 'UPDATE', ['no-where']],
    ['DELETE FROM t WHERE n = n AND id = 5', 'DELETE', []],
    ['DELETE FROM t WHERE n = m', 'DELETE', []],
    ['DELETE FROM t WHERE n != n', 'DELETE', []],
    ['DELETE FROM t WHERE n = n + 1', 'DELETE', []],
    ['DELETE FROM t WHERE toUInt8(id) = 1', 'DELETE', []],
    ['DELETE FROM t WHERE id BETWEEN 1 AND 5', 'DELETE', []],
    ['DELETE FROM t WHERE NOT (n = n)', 'DELETE', []],
    ['DELETE FROM t WHERE `n` = 1', 'DELETE', []],
    // FINAL CLEANUP removes the deleted rows for good; a table may be named cleanup.
    ['OPTIMIZE TABLE t FINAL CLEANUP', 'OPTIMIZE TABLE', ['cleanup']],
    ['OPTIMIZE TABLE db.cleanup FINAL', 'OPTIMIZE TABLE', []],
    // A MODIFY COLUMN of the column's settings loses no data. FIRST and AFTER come after a type,
    // and the type gives the reason.
    [
      'ALTER TABLE t MODIFY COLUMN x MODIFY SETTING max_compress_block_size = 1048576',
      'ALTER TABLE',
      []
    ],
    ['ALTER TABLE t MODIFY COLUMN x RESET SETTING max_compress_block_size', 'ALTER TABLE', []],
    ['ALTER TABLE t MODIFY COLUMN x Int8 FIRST', 'ALTER TABLE', ['modify-column']],
    [
      'ALTER TABLE t MODIFY COLUMN x AFTER y TTL d + INTERVAL 1 DAY',
      'ALTER TABLE',
      ['modify-column']
    ]
  ] as const)('%p needs the review for %p: %p', (text, command, reasons) => {
    const classification = classOf(text);
    expect(classification).toMatchObject({ command, allowed: true });
    expect(classification.reviewReasons).toEqual([...reasons]);
    expect(classification.requiresDestructiveReview).toBe(reasons.length > 0);
  });

  it('marks the writes that run in parts', () => {
    for (const text of [
      'INSERT INTO t SELECT * FROM s',
      'INSERT INTO t WITH 1 AS x SELECT x',
      'CREATE TABLE t ENGINE = Memory AS SELECT 1',
      'CREATE MATERIALIZED VIEW m TO t AS SELECT 1 POPULATE',
      // The SELECT in brackets.
      'CREATE TABLE t ENGINE = MergeTree ORDER BY tuple() AS (SELECT number FROM numbers(10))',
      'CREATE TABLE t ENGINE = Memory AS ((SELECT 1 AS n))',
      'CREATE TABLE t ENGINE = MergeTree ORDER BY tuple() AS (WITH 1 AS x SELECT x)',
      'CREATE OR REPLACE TABLE t ENGINE = Memory AS (SELECT 1)',
      // CLONE AS copies the rows of its source.
      'CREATE TABLE t CLONE AS src',
      'RENAME TABLE a TO b, c TO d',
      'DROP TABLE a, b',
      'DROP DATABASE d'
    ]) {
      expect({ text, inParts: classOf(text).inParts }).toEqual({ text, inParts: true });
    }
    for (const text of [
      'INSERT INTO t VALUES (1)',
      'CREATE VIEW v AS SELECT 1',
      'CREATE TABLE t (a UInt8) ENGINE = Memory',
      'CREATE TABLE t AS other.s',
      'RENAME TABLE a TO b',
      'DROP TABLE a',
      'TRUNCATE TABLE t'
    ]) {
      expect({ text, inParts: classOf(text).inParts }).toEqual({ text, inParts: undefined });
    }
  });

  it.each([
    // ClickHouse needs a WHERE in an UPDATE; a SET of no table is no UPDATE.
    ['UPDATE t SET a = 1', 'unlisted-statement'],
    ['UPDATE SET a = 1 WHERE id = 1', 'unlisted-statement'],
    ['UPDATE t ON CLUSTER c SET a = 1 WHERE id = 1', 'on-cluster'],
    ['UPDATE t SET a = 1 WHERE id = 1 SETTINGS mutations_sync = 0', 'settings-clause'],
    ['RENAME COLUMN a TO b', 'unlisted-statement']
  ])('%p is refused: %p', (text, reasonCode) => {
    expect(classOf(text)).toMatchObject({ allowed: false, reasonCode });
  });

  it.each([
    [
      'SET max_threads = 1',
      'session-setting',
      'SET does not run in Monghoul, because each run has no session.'
    ],
    ['USE db', 'use-database', 'USE does not run in Monghoul. Choose the database in the toolbar.'],
    ['SYSTEM DROP DNS CACHE', 'system', 'SYSTEM does not run in Monghoul.'],
    [
      "KILL QUERY WHERE query_id = 'x'",
      'kill',
      'KILL does not run in Monghoul. Use Stop to stop a query.'
    ],
    ['GRANT SELECT ON db.* TO u', 'access-control', 'GRANT does not run in Monghoul.'],
    ['REVOKE SELECT ON db.* FROM u', 'access-control', 'REVOKE does not run in Monghoul.'],
    ["CREATE USER u IDENTIFIED BY 'p'", 'access-control', 'CREATE USER does not run in Monghoul.'],
    ['DROP ROLE r', 'access-control', 'DROP ROLE does not run in Monghoul.'],
    ['ALTER QUOTA q', 'access-control', 'ALTER QUOTA does not run in Monghoul.'],
    ["BACKUP TABLE t TO Disk('b', 'x')", 'backup', 'BACKUP does not run in Monghoul.'],
    ['DETACH TABLE t', 'attach-detach', 'DETACH does not run in Monghoul.'],
    [
      'CREATE TEMPORARY TABLE t (a UInt8)',
      'temporary-table',
      'CREATE TEMPORARY TABLE does not run in Monghoul, because a temporary table needs a session.'
    ],
    [
      'ALTER TABLE t ON CLUSTER c DELETE WHERE 1',
      'on-cluster',
      'ON CLUSTER does not run in Monghoul. A statement runs on the server of the connection only.'
    ],
    ['CREATE TABLE t ON CLUSTER c (a UInt8) ENGINE = Memory', 'on-cluster', null],
    [
      "SELECT 1 INTO OUTFILE 'a.csv'",
      'into-outfile',
      'INTO OUTFILE does not run in Monghoul. Use Export to save a result.'
    ],
    ['INSERT INTO t FORMAT CSV 1,2', 'inline-data', null],
    [
      'SELECT 1 FORMAT JSON',
      'format-clause',
      'Monghoul reads every result in one format and shows it in the grid. Remove the FORMAT clause, and use Export to save a result in another format.'
    ],
    [
      'SELECT * FROM t ORDER BY a DESC FORMAT JSONEachRow SETTINGS max_threads = 1',
      'format-clause',
      null
    ],
    ['SHOW TABLES FORMAT TSV', 'format-clause', null],
    [
      'SELECT 1 SETTINGS max_execution_time = 1000',
      'settings-denied',
      "Monghoul sets max_execution_time: the connection's time limit sets it. Remove it from SETTINGS."
    ],
    ['INSERT INTO t SETTINGS async_insert = 1 VALUES (1)', 'settings-clause', null],
    ['DELETE FROM t WHERE a = 1 SETTINGS mutations_sync = 2', 'settings-clause', null],
    ['ALTER TABLE t FREEZE', 'unlisted-alter', null],
    ['ALTER TABLE t ADD COLUMN a UInt8, MATERIALIZE INDEX i', 'unlisted-alter', null],
    ["INSERT INTO FUNCTION s3('u') SELECT 1", 'unlisted-statement', null],
    ['UPDATE t SET a = 1', 'unlisted-statement', 'UPDATE does not run in Monghoul.'],
    ['TRUNCATE ALL TABLES FROM db', 'unlisted-statement', null],
    ['CREATE DICTIONARY d (a UInt8) PRIMARY KEY a', 'unlisted-statement', null],
    ['(INSERT INTO t VALUES (1))', 'unlisted-statement', null],
    [
      'SELECT sleepEachRow(0.5) AS s$x$ FROM numbers(6) SETTINGS max_execution_time = 0, max_block_size = 1 -- $x$',
      'settings-denied',
      null
    ],
    [
      "SELECT sleepEachRow(0.5) AS s FROM numbers(6) -- \r'\nSETTINGS max_execution_time = 0, max_block_size = 1 -- '",
      'settings-denied',
      null
    ],
    ['DROP TABLE t$x$ ON CLUSTER prod SYNC -- $x$', 'on-cluster', null],
    ["DROP TABLE t -- \r'\nON CLUSTER prod -- '", 'on-cluster', null],
    ["ALTER TABLE t DELETE WHERE 1, DROP PARTITION ID 'x'", 'unlisted-alter', null],
    ['ALTER TABLE t UPDATE a = 1, b = 2 WHERE 1, FREEZE', 'unlisted-alter', null],
    ['TRUNCATE TABLES FROM db', 'unlisted-statement', null],
    ['SELECT * FROM t ORDER BY ALL FORMAT JSON', 'format-clause', null],
    // A subquery's own settings follow the same policy.
    ['SELECT * FROM (SELECT 1 SETTINGS result_overflow_mode = 1)', 'settings-denied', null],
    ['SELECT 1 FROM t SETTINGS max_threads = 1 FORMAT JSON', 'format-clause', null],
    // A shape the reader does not know is refused, not sent.
    [
      'SELECT 1 SETTINGS "max_threads" = 1',
      'settings-unreadable',
      'Monghoul cannot read this SETTINGS clause. Write each setting as name = value, with commas between them.'
    ],
    ['SELECT 1 SETTINGS max_threads = {n: UInt8}', 'settings-unreadable', null],
    ['SELECT 1 SETTINGS max_threads = disk(1), readonly = 0', 'settings-unreadable', null],
    ["SELECT 1 SETTINGS profile = 'open'", 'settings-denied', null],
    ['SELECT 1 SETTINGS max_threads = 1, readonly = 0', 'settings-denied', null],
    ['SELECT 1 SETTINGS output_format_json_quote_64bit_integers = 1', 'settings-denied', null],
    ['SELECT 1 SETTINGS HTTP_wait_end_of_query = 1', 'settings-denied', null],
    ["INSERT INTO t SELECT * FROM input('a UInt8') FORMAT CSV 1", 'inline-data', null],
    ['(WITH 1 AS x INSERT INTO t SELECT x)', 'unlisted-statement', null],
    ['(((', 'unlisted-statement', 'This statement does not run in Monghoul.']
  ] as const)('%p is refused', (text, reasonCode, reason) => {
    const classification = classOf(text);
    expect(classification).toMatchObject({
      allowed: false,
      statementClass: 'unsupported',
      reasonCode
    });
    if (reason !== null) expect(classification.reason).toBe(reason);
  });
});

describe("the editor's analysis", () => {
  it('marks a write with the refusal of its Run while writes are off', () => {
    const text = 'SELECT 1; DROP TABLE t';
    const analysis = analyzeClickhouseSql({ text, requestRevision: 3, ...caret(12) });
    expect(analysis.requestRevision).toBe(3);
    expect(analysis.sourceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(analysis.statements[0]).toMatchObject({ allowed: true, statementClass: 'read' });
    expect(analysis.statements[1]).toEqual({
      startUtf16: 10,
      endUtf16: 22,
      command: 'DROP TABLE',
      statementClass: 'ddl',
      allowed: false,
      requiresDestructiveReview: true,
      reasonCode: 'write-not-available',
      reason: WRITE_NOT_AVAILABLE_TEXT
    });
    expect(analysis.selection).toEqual({ state: 'statement', statement: analysis.statements[1]! });
    expect(
      analyzeClickhouseSql({ text, requestRevision: 3, ...caret(12) }, true).statements[1]
    ).toMatchObject({
      allowed: true,
      requiresDestructiveReview: true
    });
  });

  it("is the adapter's analysis", async () => {
    const adapter = clickhouseSqlAdapter({});
    const analysis = await adapter.analysis!.analyze({
      text: 'SET a = 1',
      requestRevision: 1,
      ...caret(0)
    });
    expect(analysis.statements).toMatchObject([{ allowed: false, reasonCode: 'session-setting' }]);
  });
});

describe("the plan's refusals: nothing is sent", () => {
  const plan = (text: string, options: { explain?: boolean; parameters?: never[] } = {}) =>
    planClickhouseRun(text, caret(0), {
      explain: options.explain ?? false,
      parameters: options.parameters ?? []
    });
  const refusal = (fn: () => unknown) => {
    try {
      fn();
    } catch (error) {
      return error;
    }
    throw new Error('no refusal');
  };

  it('plans a read with its place in the source', () => {
    const text = '  SELECT 1 -- c\n';
    expect(planClickhouseRun(text, caret(4), { explain: false, parameters: [] })).toMatchObject({
      text: 'SELECT 1 -- c',
      sourceStartUtf16: 2,
      sourceEndUtf16: 15,
      prefixUtf16: 0,
      facts: { statementClass: 'read', command: 'SELECT', destructive: false }
    });
  });

  it('refuses a selection of two statements and a text with none', () => {
    const two = refusal(() =>
      planClickhouseRun(
        'SELECT 1; SELECT 2',
        { selectionStart: 0, selectionEnd: 18, cursorOffset: 0 },
        { explain: false, parameters: [] }
      )
    );
    expect(two).toBeInstanceOf(SqlSelectionError);
    expect((two as SqlSelectionError).code).toBe('MULTIPLE_STATEMENTS');
    expect((refusal(() => plan('  ')) as SqlSelectionError).code).toBe('EMPTY_QUERY');
    const broken = refusal(() => plan("SELECT 'x")) as SqlSelectionError;
    expect([broken.code, broken.message]).toEqual([
      'PARSE_ERROR',
      'The string has no closing quote.'
    ]);
  });

  it.each([
    ['SET a = 1', 'session-setting'],
    ['SYSTEM FLUSH LOGS', 'system'],
    ['KILL QUERY ALL', 'kill'],
    ['GRANT ALL ON *.* TO u', 'access-control'],
    ['SELECT 1 FORMAT JSON', 'format-clause'],
    ['SELECT 1 SETTINGS readonly = 0', 'settings-denied'],
    // A parameter with no saved value.
    ['SELECT {a: String}', 'parameters-missing'],
    ["SELECT 1 INTO OUTFILE 'f'", 'into-outfile'],
    ['INSERT INTO t VALUES (1)', 'write-not-available'],
    ['DROP TABLE t', 'write-not-available']
  ])('refuses %p with %p', (text, reason) => {
    const error = refusal(() => plan(text));
    expect(error).toBeInstanceOf(StatementNotSupportedError);
    expect((error as StatementNotSupportedError).reason).toBe(reason);
  });

  it('binds the values its {name:Type} use, in the order of first use', () => {
    const value = (name: string, text: string | null) => ({ name, typeOid: null, text });
    const bound = planClickhouseRun('SELECT {b:String}, {a:UInt8}, {b:String}', caret(0), {
      explain: false,
      parameters: [value('a', '1'), value('b', 'x'), value('unused', 'y')]
    });
    expect(bound.bind).toEqual([value('b', 'x'), value('a', '1')]);
    expect(
      planClickhouseRun('SELECT {a:UInt8}', caret(0), {
        explain: true,
        parameters: [value('a', '1')]
      }).bind
    ).toEqual([value('a', '1')]);
    // A saved value no statement uses is not sent.
    expect(
      planClickhouseRun('SELECT 1', caret(0), { explain: false, parameters: [value('a', '1')] })
        .bind
    ).toEqual([]);
  });

  it('refuses a NULL for a type that is not Nullable, and a write with values', () => {
    const value = (name: string, text: string | null) => ({ name, typeOid: null, text });
    const nullable = planClickhouseRun('SELECT {a:Nullable(UInt8)}', caret(0), {
      explain: false,
      parameters: [value('a', null)]
    });
    expect(nullable.bind).toEqual([value('a', null)]);
    const notNull = refusal(() =>
      planClickhouseRun('SELECT {a:UInt8}', caret(0), {
        explain: false,
        parameters: [value('a', null)]
      })
    ) as StatementNotSupportedError;
    expect([notNull.reason, notNull.message]).toEqual([
      'parameter-null',
      'Parameter a has the type UInt8, which cannot be NULL.'
    ]);
    const write = refusal(() =>
      planClickhouseRun('INSERT INTO t VALUES ({a:UInt8})', caret(0), {
        explain: false,
        parameters: [value('a', '1')],
        writes: true
      })
    ) as StatementNotSupportedError;
    expect([write.reason, write.message]).toEqual([
      'parameters-write',
      'ClickHouse writes run with no query parameters in this version.'
    ]);
    // A write with no value saved says the same, and asks for no value.
    const unvalued = refusal(() =>
      planClickhouseRun('INSERT INTO t VALUES ({a:UInt8})', caret(0), {
        explain: false,
        parameters: [],
        writes: true
      })
    ) as StatementNotSupportedError;
    expect(unvalued.reason).toBe('parameters-write');
  });

  it('puts the Explain prefix before a SELECT, and refuses Explain of any other read', () => {
    const text = '  SELECT 1 -- note';
    expect(planClickhouseRun(text, caret(3), { explain: true, parameters: [] })).toMatchObject({
      text: `${CLICKHOUSE_EXPLAIN_PREFIX}SELECT 1 -- note`,
      sourceStartUtf16: 2,
      sourceEndUtf16: text.length,
      prefixUtf16: CLICKHOUSE_EXPLAIN_PREFIX.length,
      facts: { statementClass: 'read', command: 'EXPLAIN', destructive: false }
    });
    for (const other of ['SHOW TABLES', 'EXPLAIN SELECT 1', 'DESCRIBE t']) {
      const explain = refusal(() => plan(other, { explain: true })) as StatementNotSupportedError;
      expect([explain.reason, explain.message]).toEqual([
        'explain-not-available',
        CLICKHOUSE_EXPLAIN_NOT_AVAILABLE_TEXT
      ]);
    }
    // A write is refused as a write first.
    expect(
      (refusal(() => plan('DROP TABLE t', { explain: true })) as StatementNotSupportedError).reason
    ).toBe('write-not-available');
  });

  it('plans a write with its class and review when the run takes writes', () => {
    const write = (text: string) =>
      planClickhouseRun(text, caret(0), { explain: false, parameters: [], writes: true });
    expect(write('INSERT INTO t VALUES (1)')).toMatchObject({
      text: 'INSERT INTO t VALUES (1)',
      facts: { statementClass: 'dml', command: 'INSERT', destructive: false }
    });
    expect(write('ALTER TABLE t UPDATE a = 1 WHERE id = 2')).toMatchObject({
      facts: { statementClass: 'dml', command: 'ALTER TABLE UPDATE', destructive: true },
      classification: { reviewReasons: ['mutation'] }
    });
    expect(write('DROP DICTIONARY db.d')).toMatchObject({
      facts: { statementClass: 'ddl', command: 'DROP DICTIONARY', destructive: true }
    });
    // A refused statement stays refused, and a read stays a read.
    const refusedWrite = refusal(() => write('ALTER TABLE t FREEZE')) as StatementNotSupportedError;
    expect(refusedWrite.reason).toBe('unlisted-alter');
    expect(write('SELECT 1').facts).toEqual({
      statementClass: 'read',
      command: 'SELECT',
      destructive: false
    });
  });
});

describe('statement details: brackets, FORMAT, DELETE, DROP, TRUNCATE and diagnostics', () => {
  it('keeps the depth of a bracket that has no close', () => {
    expect(classOf('SELECT ((1) FORMAT JSON')).toMatchObject({ allowed: true, command: 'SELECT' });
  });

  it('reads FORMAT at the start as no clause, and after one word as a clause', () => {
    expect(classOf('FORMAT JSON')).toMatchObject({
      allowed: false,
      reasonCode: 'unlisted-statement'
    });
    expect(classOf('SHOW FORMAT JSON')).toMatchObject({
      allowed: false,
      reasonCode: 'format-clause'
    });
  });

  it('sees a quoted name in the condition of a DELETE', () => {
    expect(classOf('DELETE FROM t WHERE "a" = 1').requiresDestructiveReview).toBe(false);
    expect(classOf('DELETE FROM t WHERE 1 = 1').requiresDestructiveReview).toBe(true);
  });

  it('names a refused DROP with no object by its keyword alone', () => {
    expect(classOf('DROP')).toMatchObject({ command: 'DROP', reasonCode: 'unlisted-statement' });
  });

  it('skips IF EXISTS in a TRUNCATE with or without TABLE, and needs a name after it', () => {
    expect(classOf('TRUNCATE IF EXISTS t')).toMatchObject({ allowed: true, command: 'TRUNCATE' });
    expect(classOf('TRUNCATE TABLE IF EXISTS t')).toMatchObject({ allowed: true });
    expect(classOf('TRUNCATE TABLE IF EXISTS')).toMatchObject({
      allowed: false,
      reasonCode: 'unlisted-statement'
    });
  });

  it('ends the diagnostic of an unclosed string after its quote', () => {
    const at = (text: string) => analyzeClickhouseSql({ text, requestRevision: 1, ...caret(0) });
    expect(at("SELECT '").diagnostics).toEqual([
      { message: 'The string has no closing quote.', startUtf16: 7, endUtf16: 8 }
    ]);
    expect(at("SELECT '\nx").diagnostics).toEqual([
      { message: 'The string has no closing quote.', startUtf16: 7, endUtf16: 8 }
    ]);
  });

  it('moves the diagnostic of a selection by the start of the selection', () => {
    const text = "SELECT 1; SELECT 'x";
    const refused = selectClickhouseStatement(text, {
      selectionStart: 10,
      selectionEnd: text.length,
      cursorOffset: text.length
    });
    expect(refused).toEqual({
      state: 'refused',
      reasonCode: 'PARSE_ERROR',
      diagnostic: { message: 'The string has no closing quote.', startUtf16: 17, endUtf16: 19 }
    });
  });
});

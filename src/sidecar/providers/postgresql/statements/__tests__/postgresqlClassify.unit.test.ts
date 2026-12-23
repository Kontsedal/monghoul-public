import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { settingCommand } from '@sidecar/providers/postgresql/run/postgresqlReads';
import {
  classifyStatement,
  destructiveReasons,
  versionRefusal
} from '@sidecar/providers/postgresql/statements/postgresqlClassify';
import {
  type PostgresStatement,
  parsePostgresStatements,
  TOO_DEEP_MESSAGE
} from '@sidecar/providers/postgresql/statements/postgresqlParser';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The statement allowlist. Each row is the SQL and what the classifier answers: the command tag,
 * the class, the refusal reason and whether a write needs the destructive review. The rows cover
 * each AST form the classifier reads and each form the allowlist names.
 */

async function only(sql: string): Promise<PostgresStatement> {
  const outcome = await parsePostgresStatements(sql);
  if (!outcome.ok) throw new Error(`parse error: ${outcome.message}`);
  expect({ sql, count: outcome.statements.length }).toEqual({ sql, count: 1 });
  return outcome.statements[0]!;
}

async function row(sql: string): Promise<string> {
  const c = classifyStatement(await only(sql));
  const parts = [c.command, c.statementClass];
  if (c.reasonCode) parts.push(c.reasonCode);
  if (c.requiresDestructiveReview) parts.push('destructive');
  expect(c.allowed).toBe(c.statementClass !== 'unsupported');
  return parts.join(' ');
}

const ROWS: [string, string][] = [
  // read
  ['SELECT 1', 'SELECT read'],
  ['VALUES (1)', 'SELECT read'],
  ['TABLE t', 'SELECT read'],
  ['SELECT 1 UNION SELECT 2', 'SELECT read'],
  ['WITH c AS (SELECT 1) SELECT * FROM c', 'SELECT read'],
  [
    'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT * FROM r',
    'SELECT read'
  ],
  ['SELECT now(), pg_sleep(0)', 'SELECT read'],
  ['SHOW search_path', 'SHOW read'],
  ['SHOW ALL', 'SHOW read'],
  ['EXPLAIN SELECT 1', 'EXPLAIN read'],
  ['EXPLAIN (COSTS off, FORMAT JSON) SELECT 1', 'EXPLAIN read'],
  // EXPLAIN of a write plans it and runs nothing: a read with no review.
  ['EXPLAIN DELETE FROM t', 'EXPLAIN read'],
  ['EXPLAIN UPDATE t SET v = 1', 'EXPLAIN read'],
  ['EXPLAIN WITH u AS (DELETE FROM t RETURNING *) SELECT * FROM u', 'EXPLAIN read'],
  // EXPLAIN ANALYZE runs the statement, so it is a read only for a read SELECT. Any
  // `analyze` option counts, whatever its value.
  ['EXPLAIN ANALYZE SELECT 1', 'EXPLAIN read'],
  ['EXPLAIN ANALYSE SELECT 1', 'EXPLAIN read'],
  ['EXPLAIN (ANALYZE) SELECT 1', 'EXPLAIN read'],
  ['EXPLAIN (ANALYZE, FORMAT JSON) SELECT * FROM t JOIN u ON u.id = t.id', 'EXPLAIN read'],
  ['EXPLAIN (ANALYZE true, BUFFERS) SELECT 1', 'EXPLAIN read'],
  ['EXPLAIN (ANALYZE false) SELECT 1', 'EXPLAIN read'],
  ['EXPLAIN (ANALYZE 0) SELECT 1', 'EXPLAIN read'],
  ['EXPLAIN ANALYZE VALUES (1)', 'EXPLAIN read'],
  ['EXPLAIN ANALYZE WITH c AS (SELECT 1) SELECT * FROM c', 'EXPLAIN read'],
  // dml
  ['INSERT INTO t VALUES (1)', 'INSERT dml'],
  ['INSERT INTO t VALUES (1) ON CONFLICT DO NOTHING', 'INSERT dml'],
  ['INSERT INTO t SELECT * FROM u', 'INSERT dml'],
  ['UPDATE t SET v = 1 WHERE id = 2', 'UPDATE dml'],
  ['UPDATE t SET v = 1', 'UPDATE dml destructive'],
  ['DELETE FROM t WHERE id = 2', 'DELETE dml'],
  ['DELETE FROM t', 'DELETE dml destructive'],
  // A MERGE with a DELETE action or NOT MATCHED BY SOURCE is destructive.
  ['MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE', 'MERGE dml destructive'],
  ['MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET v = s.v', 'MERGE dml'],
  [
    'MERGE INTO t USING s ON t.id = s.id WHEN NOT MATCHED BY SOURCE THEN UPDATE SET v = 0',
    'MERGE dml destructive'
  ],
  // A data-modifying CTE makes the whole request a write, even under a SELECT.
  ['WITH u AS (UPDATE t SET v = 1 RETURNING *) SELECT * FROM u', 'SELECT dml destructive'],
  ['WITH u AS (UPDATE t SET v = 1 WHERE id = 1 RETURNING *) SELECT * FROM u', 'SELECT dml'],
  [
    'WITH m AS (MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE RETURNING t.id) SELECT * FROM m',
    'SELECT dml destructive'
  ],
  ['WITH d AS (DELETE FROM t) INSERT INTO u SELECT 1', 'INSERT dml destructive'],
  [
    'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE RETURNING merge_action(), t.id',
    'MERGE dml destructive'
  ],
  ['UPDATE t SET v = 1 WHERE id = 1 RETURNING WITH (OLD AS o) o.v', 'UPDATE dml'],
  // ddl: the allowed forms
  ['CREATE TABLE t (id int PRIMARY KEY)', 'CREATE TABLE ddl'],
  ['CREATE SCHEMA s', 'CREATE SCHEMA ddl'],
  ['ALTER TABLE t ADD COLUMN c int', 'ALTER TABLE ddl'],
  // DROP COLUMN and ALTER COLUMN TYPE lose data.
  ['ALTER TABLE t DROP COLUMN c', 'ALTER TABLE ddl destructive'],
  ['ALTER TABLE t DROP COLUMN c CASCADE', 'ALTER TABLE ddl destructive'],
  ['ALTER TABLE t ALTER COLUMN c SET DEFAULT 1', 'ALTER TABLE ddl'],
  ['ALTER TABLE t ALTER COLUMN c DROP DEFAULT', 'ALTER TABLE ddl'],
  ['ALTER TABLE t ALTER COLUMN c SET NOT NULL', 'ALTER TABLE ddl'],
  ['ALTER TABLE t ALTER COLUMN c DROP NOT NULL', 'ALTER TABLE ddl'],
  ['ALTER TABLE t ALTER COLUMN c TYPE bigint', 'ALTER TABLE ddl destructive'],
  ['ALTER TABLE t ADD CONSTRAINT k CHECK (c > 0) NOT VALID', 'ALTER TABLE ddl'],
  ['ALTER TABLE t DROP CONSTRAINT k', 'ALTER TABLE ddl'],
  ['ALTER TABLE t VALIDATE CONSTRAINT k', 'ALTER TABLE ddl'],
  ['ALTER TABLE t ADD COLUMN c int, DROP COLUMN d', 'ALTER TABLE ddl destructive'],
  ['ALTER TABLE t RENAME TO u', 'ALTER TABLE ddl'],
  // The tree's Rename: a view, a materialized view and a schema; no destructive reason.
  ['ALTER VIEW v RENAME TO w', 'ALTER VIEW ddl'],
  ['ALTER MATERIALIZED VIEW m RENAME TO n', 'ALTER MATERIALIZED VIEW ddl'],
  ['ALTER SCHEMA s RENAME TO t', 'ALTER SCHEMA ddl'],
  // The Create View draft: a plain view, its column names and its check option.
  ['CREATE VIEW v AS SELECT 1', 'CREATE VIEW ddl'],
  ['CREATE VIEW v (a) AS SELECT 1 WITH CHECK OPTION', 'CREATE VIEW ddl'],
  ['ALTER TABLE t RENAME COLUMN a TO b', 'ALTER TABLE ddl'],
  ['CREATE INDEX i ON t (c)', 'CREATE INDEX ddl'],
  ['DROP TABLE t', 'DROP TABLE ddl destructive'],
  ['DROP TABLE t CASCADE', 'DROP TABLE ddl destructive'],
  ['DROP INDEX i', 'DROP INDEX ddl destructive'],
  ['DROP SCHEMA s', 'DROP SCHEMA ddl destructive'],
  // The tree's Drop of a view.
  ['DROP VIEW v', 'DROP VIEW ddl destructive'],
  ['DROP VIEW IF EXISTS "a.b"."c d"', 'DROP VIEW ddl destructive'],
  ['DROP MATERIALIZED VIEW m', 'DROP MATERIALIZED VIEW ddl destructive'],
  ['DROP SEQUENCE q', 'DROP SEQUENCE ddl destructive'],
  ['TRUNCATE t', 'TRUNCATE TABLE ddl destructive'],
  ['TRUNCATE t CASCADE', 'TRUNCATE TABLE ddl destructive'],
  ["COMMENT ON TABLE t IS 'x'", 'COMMENT ddl'],
  ["COMMENT ON COLUMN t.c IS 'x'", 'COMMENT ddl'],
  ["COMMENT ON INDEX i IS 'x'", 'COMMENT ddl'],
  ["COMMENT ON SCHEMA s IS 'x'", 'COMMENT ddl'],
  // Routine development in the transaction path.
  ['CREATE OR REPLACE VIEW v AS SELECT 1', 'CREATE VIEW ddl destructive'],
  ['CREATE SEQUENCE q START 10', 'CREATE SEQUENCE ddl'],
  ['ALTER SEQUENCE q INCREMENT BY 2', 'ALTER SEQUENCE ddl'],
  ['ALTER SEQUENCE q RESTART WITH 5', 'ALTER SEQUENCE ddl destructive'],
  ["CREATE TYPE mood AS ENUM ('a', 'b')", 'CREATE TYPE ddl'],
  ['CREATE TYPE pair AS (a int, b text)', 'CREATE TYPE ddl'],
  ["ALTER TYPE mood ADD VALUE 'c'", 'ALTER TYPE ddl'],
  ['CREATE DOMAIN posint AS integer CHECK (VALUE > 0)', 'CREATE DOMAIN ddl'],
  ["CREATE FUNCTION f() RETURNS int LANGUAGE sql AS 'SELECT 1'", 'CREATE FUNCTION ddl'],
  [
    "CREATE OR REPLACE FUNCTION f() RETURNS int LANGUAGE sql AS 'SELECT 1'",
    'CREATE FUNCTION ddl destructive'
  ],
  ["CREATE PROCEDURE p() LANGUAGE sql AS 'SELECT 1'", 'CREATE PROCEDURE ddl'],
  ['CREATE TRIGGER tr AFTER INSERT ON t FOR EACH ROW EXECUTE FUNCTION f()', 'CREATE TRIGGER ddl'],
  [
    'CREATE OR REPLACE TRIGGER tr AFTER INSERT ON t FOR EACH ROW EXECUTE FUNCTION f()',
    'CREATE TRIGGER ddl destructive'
  ],
  ['CREATE RULE r AS ON INSERT TO t DO INSTEAD NOTHING', 'CREATE RULE ddl destructive'],
  ['CREATE TABLE t2 AS SELECT 1', 'CREATE TABLE AS ddl'],
  ['CREATE MATERIALIZED VIEW m AS SELECT 1', 'CREATE MATERIALIZED VIEW ddl'],
  ['CREATE MATERIALIZED VIEW m AS SELECT 1 WITH NO DATA', 'CREATE MATERIALIZED VIEW ddl'],
  ['DROP TYPE mood', 'DROP TYPE ddl destructive'],
  ['DROP DOMAIN posint', 'DROP DOMAIN ddl destructive'],
  ['DROP FUNCTION f()', 'DROP FUNCTION ddl destructive'],
  ['DROP PROCEDURE p()', 'DROP PROCEDURE ddl destructive'],
  ['DROP TRIGGER tr ON t', 'DROP TRIGGER ddl destructive'],
  ['DROP RULE r ON t', 'DROP RULE ddl destructive'],
  ["COMMENT ON VIEW v IS 'x'", 'COMMENT ddl'],
  ["COMMENT ON FUNCTION f() IS 'x'", 'COMMENT ddl'],
  ["COMMENT ON SEQUENCE q IS 'x'", 'COMMENT ddl'],
  ["COMMENT ON CONSTRAINT c ON t IS 'x'", 'COMMENT ddl'],
  ['ALTER INDEX i RENAME TO j', 'ALTER INDEX ddl'],
  ['ALTER SEQUENCE q RENAME TO r', 'ALTER SEQUENCE ddl'],
  ['ALTER FUNCTION f() RENAME TO g', 'ALTER FUNCTION ddl'],
  ['ALTER TYPE mood RENAME TO feeling', 'ALTER TYPE ddl'],
  ['ALTER TABLE t ALTER COLUMN a SET STATISTICS 100', 'ALTER TABLE ddl'],
  ['ALTER TABLE t DISABLE TRIGGER tr', 'ALTER TABLE ddl destructive'],
  ['ALTER TABLE t ENABLE TRIGGER tr', 'ALTER TABLE ddl'],
  ['ALTER TABLE t ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY', 'ALTER TABLE ddl'],
  // The maintenance that runs in a transaction block.
  ['ANALYZE t', 'ANALYZE ddl'],
  ['ANALYZE', 'ANALYZE ddl'],
  ['ANALYZE VERBOSE t (a, b)', 'ANALYZE ddl'],
  ['REINDEX TABLE t', 'REINDEX ddl'],
  ['REINDEX INDEX i', 'REINDEX ddl'],
  ['REFRESH MATERIALIZED VIEW m', 'REFRESH MATERIALIZED VIEW ddl destructive'],
  ['REFRESH MATERIALIZED VIEW m WITH NO DATA', 'REFRESH MATERIALIZED VIEW ddl destructive'],
  ['CLUSTER t', 'CLUSTER ddl destructive'],
  ['CLUSTER t USING i', 'CLUSTER ddl destructive'],
  // ddl: the forms the allowlist refuses
  ['CREATE TEMP TABLE t (id int)', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE UNLOGGED TABLE t (id int)', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE TABLE t (id int) PARTITION BY RANGE (id)', 'CREATE TABLE unsupported unlisted-ddl'],
  [
    'CREATE TABLE c PARTITION OF p FOR VALUES FROM (1) TO (2)',
    'CREATE TABLE unsupported unlisted-ddl'
  ],
  ['CREATE TABLE c () INHERITS (p)', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE TABLE t OF mytype', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE TEMP TABLE t AS SELECT 1', 'CREATE TABLE AS unsupported unlisted-ddl'],
  ['CREATE UNLOGGED TABLE t AS SELECT 1', 'CREATE TABLE AS unsupported unlisted-ddl'],
  ['CREATE TABLE t AS SELECT * FROM u FOR UPDATE', 'CREATE TABLE AS unsupported unlisted-ddl'],
  ['CREATE TABLE t WITH (fillfactor = 70) AS SELECT 1', 'CREATE TABLE AS unsupported unlisted-ddl'],
  ['CREATE TABLE t AS EXECUTE q', 'CREATE TABLE AS unsupported unlisted-ddl'],
  ['CREATE TEMP SEQUENCE q', 'CREATE SEQUENCE unsupported unlisted-ddl'],
  ['CREATE UNLOGGED SEQUENCE q', 'CREATE SEQUENCE unsupported unlisted-ddl'],
  ['CREATE SEQUENCE pg_temp.q', 'CREATE SEQUENCE unsupported unlisted-ddl'],
  // A routine, a domain and an enum named in the temporary schema.
  [
    "CREATE FUNCTION pg_temp.f() RETURNS int LANGUAGE sql AS 'SELECT 1'",
    'CREATE FUNCTION unsupported unlisted-ddl'
  ],
  ['CREATE DOMAIN pg_temp.d AS integer', 'CREATE DOMAIN unsupported unlisted-ddl'],
  ["CREATE TYPE pg_temp.m AS ENUM ('a')", 'CREATE TYPE unsupported unlisted-ddl'],
  ['ALTER FUNCTION f() SECURITY DEFINER', 'AlterFunctionStmt unsupported unlisted-ddl'],
  ['CREATE SCHEMA s CREATE TABLE t (id int)', 'CREATE SCHEMA unsupported unlisted-ddl'],
  [
    'ALTER TABLE p ATTACH PARTITION c FOR VALUES FROM (1) TO (2)',
    'ALTER TABLE unsupported unlisted-ddl'
  ],
  ['ALTER TABLE p DETACH PARTITION c', 'ALTER TABLE unsupported unlisted-ddl'],
  ['ALTER TABLE t OWNER TO r', 'ALTER TABLE unsupported unlisted-ddl'],
  // One refused subcommand refuses the whole statement.
  ['ALTER TABLE t ADD COLUMN c int, OWNER TO r', 'ALTER TABLE unsupported unlisted-ddl'],
  ['ALTER TABLE t ENABLE ROW LEVEL SECURITY', 'ALTER TABLE unsupported unlisted-ddl'],
  ['ALTER TABLE t RENAME CONSTRAINT a TO b', 'ALTER unsupported unlisted-ddl'],
  ['ALTER VIEW v RENAME COLUMN a TO b', 'ALTER unsupported unlisted-ddl'],
  ['ALTER MATERIALIZED VIEW m RENAME COLUMN a TO b', 'ALTER unsupported unlisted-ddl'],
  ['ALTER FOREIGN TABLE f RENAME COLUMN a TO b', 'ALTER unsupported unlisted-ddl'],
  ['ALTER FOREIGN TABLE f ADD COLUMN c int', 'ALTER TABLE unsupported unlisted-ddl'],
  ['ALTER VIEW v ALTER COLUMN c SET DEFAULT 1', 'ALTER TABLE unsupported unlisted-ddl'],
  ['CREATE TEMP VIEW v AS SELECT 1', 'CREATE VIEW unsupported unlisted-ddl'],
  ['CREATE VIEW pg_temp.v AS SELECT 1', 'CREATE VIEW unsupported unlisted-ddl'],
  ['CREATE VIEW v WITH (security_barrier) AS SELECT 1', 'CREATE VIEW unsupported unlisted-ddl'],
  ['ALTER FOREIGN TABLE f RENAME TO g', 'ALTER unsupported unlisted-ddl'],
  ['DROP EXTENSION hstore', 'DROP unsupported unlisted-ddl'],
  ["COMMENT ON EXTENSION hstore IS 'x'", 'COMMENT unsupported unlisted-ddl'],
  // the statements the allowlist refuses outright
  ['SELECT 1 INTO t2', 'SELECT unsupported select-into'],
  ['SELECT * FROM t FOR UPDATE', 'SELECT unsupported row-lock'],
  ['SELECT * FROM t FOR SHARE', 'SELECT unsupported row-lock'],
  ['SELECT * FROM (SELECT * FROM t FOR SHARE) x', 'SELECT unsupported row-lock'],
  ['WITH c AS (SELECT * FROM t FOR UPDATE) SELECT * FROM c', 'SELECT unsupported row-lock'],
  ['INSERT INTO t SELECT * FROM u FOR UPDATE', 'INSERT unsupported row-lock'],
  // EXPLAIN ANALYZE of a write would run the write, whatever the option's value.
  ['EXPLAIN ANALYZE DELETE FROM t WHERE id = 1', 'EXPLAIN unsupported explain-analyze'],
  ['EXPLAIN (ANALYZE false, COSTS off) DELETE FROM t', 'EXPLAIN unsupported explain-analyze'],
  ['EXPLAIN (ANALYZE 0) UPDATE t SET v = 1 WHERE id = 1', 'EXPLAIN unsupported explain-analyze'],
  ['EXPLAIN ANALYZE INSERT INTO t VALUES (1)', 'EXPLAIN unsupported explain-analyze'],
  [
    'EXPLAIN ANALYZE MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE',
    'EXPLAIN unsupported explain-analyze'
  ],
  // A SELECT with a data-modifying CTE is a write: `queryClass`'s test, not the outer node.
  [
    'EXPLAIN ANALYZE WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d',
    'EXPLAIN unsupported explain-analyze'
  ],
  [
    'EXPLAIN ANALYZE SELECT (WITH d AS (DELETE FROM t RETURNING 1) SELECT 1)',
    'EXPLAIN unsupported explain-analyze'
  ],
  // A refused read and another statement kind stay refused under ANALYZE.
  ['EXPLAIN ANALYZE SELECT * FROM t FOR UPDATE', 'EXPLAIN unsupported explain-analyze'],
  ['EXPLAIN ANALYZE CREATE TABLE t AS SELECT 1', 'EXPLAIN unsupported explain-analyze'],
  ['EXPLAIN ANALYZE EXECUTE q', 'EXPLAIN unsupported explain-analyze'],
  ['EXPLAIN CREATE TABLE t AS SELECT 1', 'EXPLAIN unsupported explain-other'],
  ['EXPLAIN SELECT * FROM t FOR UPDATE', 'EXPLAIN unsupported explain-other'],
  ['EXPLAIN EXECUTE q', 'EXPLAIN unsupported explain-other'],
  // DO and CALL run code Monghoul cannot read: a write that always asks.
  ['CALL p()', 'CALL dml destructive'],
  ['DO $$ BEGIN END $$', 'DO dml destructive'],
  ['COPY t TO STDOUT', 'COPY unsupported copy'],
  ['COPY t FROM STDIN', 'COPY unsupported copy'],
  ['PREPARE q AS SELECT 1', 'PREPARE unsupported prepared-statement'],
  ['EXECUTE q', 'EXECUTE unsupported prepared-statement'],
  ['DEALLOCATE q', 'DEALLOCATE unsupported prepared-statement'],
  // A SET of the safe list is a read that changes the session; it is allowed in a script
  // only. The run's own settings, the transaction mode and the role stay refused.
  ['SET search_path = s', 'SET read'],
  ['SET work_mem = 1024', 'SET read'],
  ["SET LOCAL work_mem = '64MB'", 'SET read'],
  ['SET enable_seqscan = off', 'SET read'],
  ['SET work_mem TO DEFAULT', 'SET read'],
  ['SET LOCAL statement_timeout = 0', 'SET unsupported session-setting'],
  ['SET lock_timeout = 0', 'SET unsupported session-setting'],
  ['SET TIME ZONE UTC', 'SET unsupported session-setting'],
  ['SET ROLE admin', 'SET unsupported session-setting'],
  ['SET SESSION AUTHORIZATION admin', 'SET unsupported session-setting'],
  ['SET TRANSACTION ISOLATION LEVEL SERIALIZABLE', 'SET unsupported session-setting'],
  ['SET default_transaction_read_only = off', 'SET unsupported session-setting'],
  ['SET myapp.user_id = 7', 'SET unsupported session-setting'],
  ['SET work_mem FROM CURRENT', 'SET unsupported session-setting'],
  // A dotted custom setting never matches a prefix of the safe list.
  ["SET jit.custom = 'on'", 'SET unsupported session-setting'],
  ["SET enable_custom.flag = 'on'", 'SET unsupported session-setting'],
  // A setting's name is not case-sensitive: "Work_Mem" is work_mem.
  ['SET "Work_Mem" = 1024', 'SET read'],
  ['RESET search_path', 'RESET read'],
  ['RESET statement_timeout', 'RESET unsupported session-setting'],
  ['RESET ALL', 'RESET read'],
  ['DISCARD ALL', 'DISCARD unsupported session-setting'],
  ['BEGIN', 'BEGIN unsupported transaction-control'],
  ['START TRANSACTION', 'START unsupported transaction-control'],
  ['COMMIT', 'COMMIT unsupported transaction-control'],
  ['ROLLBACK', 'ROLLBACK unsupported transaction-control'],
  ['SAVEPOINT a', 'SAVEPOINT unsupported transaction-control'],
  ['ROLLBACK TO SAVEPOINT a', 'ROLLBACK TO unsupported transaction-control'],
  // A whole database's rewrite stays refused.
  ['REINDEX DATABASE d', 'REINDEX unsupported maintenance'],
  ['REINDEX SYSTEM d', 'REINDEX unsupported maintenance'],
  ['CLUSTER', 'CLUSTER unsupported maintenance'],
  ['CHECKPOINT', 'CHECKPOINT unsupported maintenance'],
  ['CREATE ROLE r', 'CREATE ROLE unsupported administration'],
  ['ALTER ROLE r SUPERUSER', 'ALTER ROLE unsupported administration'],
  ['DROP ROLE r', 'DROP ROLE unsupported administration'],
  ['GRANT SELECT ON t TO r', 'GRANT unsupported administration'],
  ['GRANT r TO s', 'GRANT unsupported administration'],
  ['CREATE DATABASE d', 'CREATE DATABASE unsupported administration'],
  ['DROP DATABASE d', 'DROP DATABASE unsupported administration'],
  ['CREATE EXTENSION hstore', 'CREATE EXTENSION unsupported administration'],
  ["ALTER SYSTEM SET work_mem = '1MB'", 'ALTER SYSTEM unsupported administration'],
  ["LOAD 'auto_explain'", 'LOAD unsupported administration'],
  ['LISTEN ch', 'ListenStmt unsupported unlisted-statement'],
  ["NOTIFY ch, 'x'", 'NotifyStmt unsupported unlisted-statement'],
  ['LOCK TABLE t', 'LockStmt unsupported unlisted-statement'],
  // Writes under a sublink or a VALUES list, INTO below the top, a WHERE-less write with FROM or
  // USING, a foreign key's CASCADE, the temporary schema, and the CREATE TABLE options the
  // allowlist does not name.
  ['SELECT (WITH d AS (DELETE FROM t RETURNING 1) SELECT 1)', 'SELECT dml destructive'],
  ['VALUES ((WITH d AS (DELETE FROM t WHERE id = 1 RETURNING 1) SELECT 1))', 'SELECT dml'],
  ['SELECT * FROM (SELECT 1 INTO t) x', 'SELECT unsupported select-into'],
  ['UPDATE t SET v = 1 FROM u', 'UPDATE dml destructive'],
  ['UPDATE t SET v = 1 FROM u WHERE u.id = t.id', 'UPDATE dml'],
  ['DELETE FROM t USING u', 'DELETE dml destructive'],
  ['CREATE TABLE t (id int REFERENCES p ON DELETE CASCADE)', 'CREATE TABLE ddl destructive'],
  [
    'ALTER TABLE t ADD CONSTRAINT f FOREIGN KEY (a) REFERENCES p ON UPDATE CASCADE',
    'ALTER TABLE ddl destructive'
  ],
  ['CREATE TABLE t (id int REFERENCES p ON DELETE SET NULL)', 'CREATE TABLE ddl'],
  ['CREATE TABLE pg_temp.t (id int)', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE TABLE pg_temp_3.t (id int)', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE TABLE PG_TEMP.t (id int)', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE INDEX i ON pg_temp.t (c)', 'CREATE INDEX unsupported unlisted-ddl'],
  ['ALTER TABLE pg_temp.t ADD COLUMN c int', 'ALTER TABLE unsupported unlisted-ddl'],
  // A quoted upper-case name is an ordinary schema, not the temporary one.
  ['CREATE TABLE "PG_TEMP".t (id int)', 'CREATE TABLE ddl'],
  ['CREATE TABLE t (LIKE p)', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE TABLE t (id int) WITH (fillfactor = 70)', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE TABLE t (id int) TABLESPACE x', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE TABLE t (id int) USING heap', 'CREATE TABLE unsupported unlisted-ddl'],
  ['CREATE TABLE t (id int) ON COMMIT DROP', 'CREATE TABLE unsupported unlisted-ddl'],
  // A read of a temporary table is a read: the schema rule is for DDL only.
  ['SELECT * FROM pg_temp.t', 'SELECT read']
];

describe('the allowlist', () => {
  it('classifies each form', async () => {
    const actual: [string, string][] = [];
    for (const [sql] of ROWS) actual.push([sql, await row(sql)]);
    expect(actual).toEqual(ROWS);
  });

  it('an allowed statement has no reason; a refused one has no review', async () => {
    const read = classifyStatement(await only('SELECT 1'));
    expect(read).toEqual({
      command: 'SELECT',
      statementClass: 'read',
      allowed: true,
      requiresDestructiveReview: false
    });
    expect('reasonCode' in read).toBe(false);
    expect(classifyStatement(await only('SELECT 1 INTO t'))).toEqual({
      command: 'SELECT',
      statementClass: 'unsupported',
      allowed: false,
      requiresDestructiveReview: false,
      reasonCode: 'select-into'
    });
  });

  it('a write class never classifies as read', async () => {
    let parsed = 0;
    for (const sql of [
      'WITH u AS (UPDATE t SET v = 1 RETURNING *) SELECT * FROM u',
      'WITH a AS (SELECT 1), b AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM a, b',
      'SELECT * FROM (WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d) x',
      'SELECT 1 UNION ALL (WITH d AS (DELETE FROM t RETURNING 1) SELECT * FROM d)'
    ]) {
      const outcome = await parsePostgresStatements(sql);
      // PostgreSQL's grammar may refuse a write CTE below the top; then nothing runs at all.
      if (!outcome.ok) continue;
      parsed++;
      expect({ sql, class: classifyStatement(outcome.statements[0]!).statementClass }).toEqual({
        sql,
        class: 'dml'
      });
    }
    // The control: the case did not pass by skipping every row.
    expect(parsed).toBeGreaterThanOrEqual(2);
  });
});

describe('a deep statement', () => {
  // The parser's depth limit is the platform's native stack: about 5 700 terms on macOS arm64,
  // more on Linux x86_64. The parsed cases stay under it on every platform; the synthetic tree
  // is what proves the walk keeps its own stack.
  const TERMS = 4000;
  const sumOf = (terms: number) => `SELECT ${Array.from({ length: terms }, () => '1').join('+')}`;

  it('classifies a 4 000-term expression and a long UNION chain without a stack overflow', async () => {
    expect(classifyStatement(await only(sumOf(TERMS)))).toMatchObject({ statementClass: 'read' });
    const union = Array.from({ length: TERMS }, (_, i) => `SELECT ${i}`).join(' UNION ALL ');
    expect(classifyStatement(await only(union))).toMatchObject({ statementClass: 'read' });
    // A tree deeper than any call stack: the parser cannot build one, so the case builds one by
    // hand. A recursive walk overflows here.
    let tree: unknown = { DeleteStmt: { relation: { relname: 't' } } };
    for (let i = 0; i < 100_000; i++) tree = { A_Expr: { lexpr: tree } };
    const synthetic = {
      node: 'SelectStmt',
      stmt: { SelectStmt: { targetList: [tree] } },
      byteStart: 0,
      byteEnd: 0,
      startUtf16: 0,
      endUtf16: 0,
      text: ''
    } as unknown as PostgresStatement;
    expect(classifyStatement(synthetic)).toMatchObject({ statementClass: 'dml' });
    // The control: a write at the bottom of the deep tree is still seen.
    const deep = `${sumOf(TERMS)} + (WITH d AS (DELETE FROM t RETURNING 1) SELECT 1)`;
    expect(classifyStatement(await only(deep))).toMatchObject({ statementClass: 'dml' });
  });

  it('a statement too deep for the parser answers a parse error, and the parser still works', async () => {
    expect(await parsePostgresStatements(sumOf(50_000))).toEqual({
      ok: false,
      message: TOO_DEEP_MESSAGE,
      positionUtf16: null
    });
    expect(classifyStatement(await only('SELECT 1'))).toMatchObject({ statementClass: 'read' });
  });
});

describe('the server-version gates', () => {
  const at = async (sql: string, version: number) => versionRefusal(await only(sql), version);
  const MERGE_RETURNING =
    'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE RETURNING merge_action(), t.id';
  const MERGE_IN_WITH =
    'WITH m AS (MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE RETURNING t.id) SELECT * FROM m';
  const RETURNING_OLD = 'UPDATE t SET v = 1 WHERE id = 1 RETURNING WITH (OLD AS o) o.v';
  const BY_SOURCE =
    'MERGE INTO t USING s ON t.id = s.id WHEN NOT MATCHED BY SOURCE THEN UPDATE SET v = 0';

  it('each gate refuses below its version and allows from it', async () => {
    expect(await at(MERGE_RETURNING, 169999)).toEqual({
      feature: 'MERGE ... RETURNING',
      minimumVersion: 170000
    });
    expect(await at(MERGE_RETURNING, 170000)).toBeNull();
    expect(await at(MERGE_IN_WITH, 160004)).toEqual({
      feature: 'MERGE inside WITH',
      minimumVersion: 170000
    });
    expect(await at(MERGE_IN_WITH, 170000)).toBeNull();
    expect(await at(RETURNING_OLD, 170006)).toEqual({
      feature: 'RETURNING WITH (OLD | NEW AS ...)',
      minimumVersion: 180000
    });
    expect(await at(RETURNING_OLD, 180000)).toBeNull();
    // NOT MATCHED BY SOURCE came with PostgreSQL 17.
    expect(await at(BY_SOURCE, 160004)).toEqual({
      feature: 'WHEN NOT MATCHED BY SOURCE',
      minimumVersion: 170000
    });
    expect(await at(BY_SOURCE, 170000)).toBeNull();
  });

  it('an EXPLAIN of a gated form is a read, and the gate still refuses it', async () => {
    for (const sql of [
      `EXPLAIN ${MERGE_RETURNING}`,
      `EXPLAIN ${MERGE_IN_WITH}`,
      `EXPLAIN ${RETURNING_OLD}`
    ]) {
      const statement = await only(sql);
      expect(classifyStatement(statement).statementClass).toBe('read');
      expect(versionRefusal(statement, 150000)).not.toBeNull();
    }
  });

  it('PostgreSQL 15 forms pass on 15; a bare old.col is the server error', async () => {
    for (const sql of [
      'SELECT 1',
      'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE',
      'UPDATE t SET v = 1 RETURNING v',
      'UPDATE t SET v = v + 1 RETURNING old.v, new.v'
    ]) {
      expect({ sql, refusal: await at(sql, 150000) }).toEqual({ sql, refusal: null });
    }
  });
});

describe('the value of a SET', () => {
  const settingOf = async (sql: string) => {
    const parsed = await parsePostgresStatements(sql);
    if (!parsed.ok) throw new Error(parsed.message);
    return classifyStatement(parsed.statements[0]!).session;
  };

  it('reads constants, and quotes each search_path name, so the text is never sent', async () => {
    expect(await settingOf("SET work_mem = '64MB'")).toMatchObject({ value: '64MB' });
    expect(await settingOf('SET work_mem = 1024')).toMatchObject({ value: '1024' });
    expect(await settingOf('SET enable_seqscan = off')).toMatchObject({ value: 'off' });
    expect(await settingOf("SET search_path = 'a,b', public")).toMatchObject({
      value: '"a,b", "public"'
    });
    expect(await settingOf('SET work_mem TO DEFAULT')).toMatchObject({ reset: true, value: null });
    // The command bound for set_config: the value is a parameter, not SQL text.
    const setting = await settingOf("SET work_mem = '64MB'");
    expect(settingCommand(setting!)).toEqual({
      text: 'SELECT pg_catalog.set_config($1, $2, false)',
      values: ['work_mem', '64MB']
    });
    expect(settingCommand({ name: null, local: false, reset: true, value: null })).toEqual({
      text: 'RESET ALL'
    });
    expect(() =>
      settingCommand({ name: 'x; DROP TABLE t', local: false, reset: true, value: null })
    ).toThrow();
  });
});

describe('the review reasons of each command form', () => {
  const REASONS: [string, string[]][] = [
    ['CREATE OR REPLACE VIEW v AS SELECT 1', ['or-replace']],
    ["CREATE OR REPLACE FUNCTION f() RETURNS int LANGUAGE sql AS 'SELECT 1'", ['or-replace']],
    ['CREATE OR REPLACE RULE r AS ON INSERT TO t DO INSTEAD NOTHING', ['rule']],
    ['ALTER SEQUENCE q RESTART', ['sequence-restart']],
    ['ALTER SEQUENCE q INCREMENT BY 2', []],
    ['REFRESH MATERIALIZED VIEW m', ['refresh']],
    ['CLUSTER t', ['rewrite']],
    ['DROP FUNCTION f() CASCADE', ['drop', 'cascade']],
    ['ANALYZE t', []],
    ['REINDEX TABLE t', []],
    ['ALTER TABLE t DISABLE TRIGGER tr', ['disable-trigger']],
    ['ALTER TABLE t ENABLE TRIGGER tr', []]
  ];
  for (const [sql, reasons] of REASONS) {
    it(sql, async () => {
      expect(destructiveReasons(await only(sql))).toEqual(reasons as never);
    });
  }
});

describe('the commands outside a transaction', () => {
  const ROWS: [string, string][] = [
    ['VACUUM t', 'VACUUM ddl'],
    ['VACUUM', 'VACUUM ddl'],
    ['VACUUM ANALYZE t', 'VACUUM ddl'],
    ['VACUUM (VERBOSE, ANALYZE) t', 'VACUUM ddl'],
    ['VACUUM FULL t', 'VACUUM ddl destructive'],
    ['VACUUM (FULL) t', 'VACUUM ddl destructive'],
    ['VACUUM (FULL true) t', 'VACUUM ddl destructive'],
    ['VACUUM (FULL false) t', 'VACUUM ddl'],
    ['VACUUM (FULL off) t', 'VACUUM ddl'],
    ['REINDEX TABLE CONCURRENTLY t', 'REINDEX ddl'],
    ['REINDEX INDEX CONCURRENTLY i', 'REINDEX ddl'],
    ['REINDEX SCHEMA public', 'REINDEX ddl'],
    ['REINDEX SCHEMA CONCURRENTLY public', 'REINDEX ddl'],
    ['REFRESH MATERIALIZED VIEW CONCURRENTLY m', 'REFRESH MATERIALIZED VIEW ddl destructive'],
    ['CREATE INDEX CONCURRENTLY i ON t (c)', 'CREATE INDEX ddl'],
    ['CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS i ON t (c)', 'CREATE INDEX ddl'],
    ['DROP INDEX CONCURRENTLY i', 'DROP INDEX ddl destructive']
  ];
  for (const [sql, expected] of ROWS) {
    it(sql, async () => {
      expect(await row(sql)).toBe(expected);
      expect(classifyStatement(await only(sql)).noTransaction).toBe(true);
    });
  }

  it('the forms a transaction allows carry no flag', async () => {
    for (const sql of ['ANALYZE t', 'REINDEX TABLE t', 'CLUSTER t', 'CREATE INDEX i ON t (c)']) {
      expect(classifyStatement(await only(sql)).noTransaction).toBeUndefined();
    }
  });

  it('a refused whole-database rewrite says what runs', async () => {
    expect(classifyStatement(await only('REINDEX DATABASE d')).reasonText).toMatch(
      /^REINDEX DATABASE and REINDEX SYSTEM do not run/
    );
    expect(classifyStatement(await only('CLUSTER')).reasonText).toMatch(/Name the table\.$/);
  });

  it('VACUUM FULL gives the rewrite reason', async () => {
    expect(destructiveReasons(await only('VACUUM FULL t'))).toEqual(['rewrite']);
    expect(destructiveReasons(await only('VACUUM t'))).toEqual([]);
  });
});

describe("the script confirm scene's reasons", () => {
  // The scenes' own statements and the confirm's reasons, read from the fixture file
  // (`.storybook/fixtures/postgresqlScriptStatements.json`), so a change there is checked here.
  const sets = JSON.parse(
    readFileSync(join(REPO_ROOT, '.storybook/fixtures/postgresqlScriptStatements.json'), 'utf8')
  ) as { script: string[]; review: string[]; reviewReasons: string[] };

  it("the scenes' script has no write that needs a review: its UPDATE has a WHERE", async () => {
    expect(sets.script).toHaveLength(4);
    for (const sql of sets.script) expect(destructiveReasons(await only(sql))).toEqual([]);
  });

  it("the confirm's reasons are the ones the classifier gives its script", async () => {
    const reasons = new Set<string>();
    for (const sql of sets.review) {
      for (const reason of destructiveReasons(await only(sql))) reasons.add(reason);
    }
    expect([...reasons]).toEqual(sets.reviewReasons);
    expect(sets.reviewReasons).toEqual(['no-where']);
  });
});

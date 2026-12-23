import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROVIDER_UNAVAILABLE } from '@shared/providers/providerErrors';
import {
  codePointToUtf16,
  createParserLoader,
  embeddedParserLoad,
  loadPostgresParser,
  PostgresParserUnavailableError,
  type PostgresStatement,
  parsePostgresStatements
} from '@sidecar/providers/postgresql/statements/postgresqlParser';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The PostgreSQL parser adapter. The cases run the pinned parser through the app's loader under
 * `bun test`. The packaged binaries repeat a smaller set.
 */

const ROOT = REPO_ROOT;

/** `sql` parsed; the case fails on a parse error. */
async function statementsOf(sql: string): Promise<PostgresStatement[]> {
  const outcome = await parsePostgresStatements(sql);
  if (!outcome.ok) throw new Error(`parse error: ${outcome.message}`);
  return outcome.statements;
}

describe('the pins and the patch', () => {
  it('package.json pins each PostgreSQL package to an exact version', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
      patchedDependencies: Record<string, string>;
    };
    expect({
      'pgsql-parser': pkg.dependencies['pgsql-parser'],
      'libpg-query': pkg.dependencies['libpg-query']
    }).toEqual({ 'pgsql-parser': '18.4.10', 'libpg-query': '18.3.0' });
    expect(pkg.patchedDependencies).toMatchObject({
      'libpg-query@18.3.0': 'patches/libpg-query@18.3.0.patch'
    });
  });

  it('the installed parser is the pinned one, and both glue entries carry the patch', () => {
    const version = (name: string) =>
      (
        JSON.parse(readFileSync(join(ROOT, 'node_modules', name, 'package.json'), 'utf8')) as {
          version: string;
        }
      ).version;
    expect([version('pgsql-parser'), version('libpg-query')]).toEqual(['18.4.10', '18.3.0']);
    for (const entry of ['index.js', 'index.cjs']) {
      const glue = readFileSync(join(ROOT, 'node_modules/libpg-query/wasm', entry), 'utf8');
      // The control: this is the glue that defines the load.
      expect(glue).toContain('function instantiate()');
      // The stock glue calls `instantiate()` at import; the patched glue does not.
      expect(glue).not.toMatch(/^instantiate\(\);/m);
      expect(glue).toContain('// Patched: no load at import.');
    }
  });
});

describe('the loader', () => {
  it('loads the pinned parser once; every caller shares the module', async () => {
    const [first, second] = await Promise.all([loadPostgresParser(), loadPostgresParser()]);
    expect(first).toBe(second);
    expect(loadPostgresParser()).toBe(loadPostgresParser());
    // PostgreSQL 18's grammar: the parser reports 180006 for libpg_query 18.
    expect(first.parseSync('SELECT 1').version).toBe(180006);
  });

  it('bytes that do not compile answer the bounded error, and no later call retries', async () => {
    let reads = 0;
    // The real parser: its glue compiles the bytes it is given.
    const load = createParserLoader({
      readWasm: async () => {
        reads++;
        return new Uint8Array([0, 1, 2, 3]).buffer;
      },
      importParser: () => import('pgsql-parser')
    });
    const error = await rejection<PostgresParserUnavailableError>(load());
    expect(error).toBeInstanceOf(PostgresParserUnavailableError);
    expect(error.code).toBe(PROVIDER_UNAVAILABLE);
    expect(error.message).toBe(
      'The PostgreSQL parser is unavailable (PROVIDER_UNAVAILABLE): it failed to load (CompileError).'
    );
    expect(await rejection<PostgresParserUnavailableError>(load())).toBe(error);
    expect(reads).toBe(1);
  });

  it('the embedded load started the parser from the embedded bytes', async () => {
    await loadPostgresParser();
    expect(embeddedParserLoad).toEqual({ fromBytes: true, wasmBytes: 1700781 });
  });

  it('a module that does not start answers the bounded error; the glue never falls back to its file', async () => {
    // A valid module with no exports: it compiles, and the glue cannot start an instance from it.
    // A glue that read its own file next to it would load the parser here instead.
    const empty = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]).buffer;
    const report = { fromBytes: false, wasmBytes: 0 };
    const load = createParserLoader(
      { readWasm: async () => empty, importParser: () => import('pgsql-parser') },
      report
    );
    const error = await rejection<PostgresParserUnavailableError>(load());
    expect(error.message).toBe(
      'The PostgreSQL parser is unavailable (PROVIDER_UNAVAILABLE): it failed to load (Error).'
    );
    expect(report).toEqual({ fromBytes: false, wasmBytes: 8 });
    // The failed start left the shared glue alone: the embedded parser still parses.
    expect((await loadPostgresParser()).parseSync('SELECT 1').version).toBe(180006);
  });

  it('a cause that is not an Error names its type, never its text', async () => {
    const load = createParserLoader({
      readWasm: () => Promise.reject('C:/build/node_modules/libpg-query/wasm/libpg-query.wasm'),
      importParser: () => import('pgsql-parser')
    });
    const error = await rejection<PostgresParserUnavailableError>(load());
    expect(error.message).toBe(
      'The PostgreSQL parser is unavailable (PROVIDER_UNAVAILABLE): it failed to load (string).'
    );
  });

  it('a missing WASM file answers the bounded error and names no path', async () => {
    const load = createParserLoader({
      readWasm: () => Bun.file(join(ROOT, 'no-such-dir', 'libpg-query.wasm')).arrayBuffer(),
      importParser: () => import('pgsql-parser')
    });
    const error = await rejection<PostgresParserUnavailableError>(load());
    expect(error).toBeInstanceOf(PostgresParserUnavailableError);
    expect(error.message).not.toContain('no-such-dir');
  });
});

describe('statement ranges', () => {
  // The text holds a quoted identifier with `;`, a nested comment with `;`, an emoji before a
  // boundary, a dollar-quoted body with `;` and `$$`, and a trailing comment.
  const SQL = [
    `SELECT "we""ird;col" AS "a;b", '😀;' AS e /* outer /* nested ; */ still ; */;`,
    '  SELECT $tag$ body ; $$ inner $$ $tag$ AS d; -- c ;',
    `  SELECT '🐘' AS z  -- tail`,
    ''
  ].join('\n');

  it('splits at the real semicolons only', async () => {
    const statements = await statementsOf(SQL);
    expect(statements.map((statement) => statement.text)).toEqual([
      `SELECT "we""ird;col" AS "a;b", '😀;' AS e /* outer /* nested ; */ still ; */`,
      'SELECT $tag$ body ; $$ inner $$ $tag$ AS d',
      // The last statement runs to the end of the source: the parser gives it no length.
      `SELECT '🐘' AS z  -- tail\n`
    ]);
    expect(statements.map((statement) => statement.node)).toEqual([
      'SelectStmt',
      'SelectStmt',
      'SelectStmt'
    ]);
  });

  it('the parser counts UTF-8 bytes; the UTF-16 range matches the text', async () => {
    const statements = await statementsOf(SQL);
    expect(statements.map((s) => [s.byteStart, s.byteEnd, s.startUtf16, s.endUtf16])).toEqual([
      [0, 78, 0, 76],
      [82, 124, 80, 122],
      [135, 163, 133, 159]
    ]);
    const bytes = Buffer.from(SQL, 'utf8');
    for (const statement of statements) {
      expect(SQL.slice(statement.startUtf16, statement.endUtf16)).toBe(statement.text);
      expect(bytes.subarray(statement.byteStart, statement.byteEnd).toString('utf8')).toBe(
        statement.text
      );
    }
    // The control: the byte numbers used as string indexes cut the wrong text after the emoji.
    expect(SQL.slice(statements[1]!.byteStart, statements[1]!.byteEnd)).not.toBe(
      statements[1]!.text
    );
  });

  it('a leading comment is outside the range; empty statements are left out', async () => {
    const [only] = await statementsOf('  /* c */ SELECT 1');
    expect([only!.byteStart, only!.text]).toEqual([10, 'SELECT 1']);
    expect((await statementsOf('SELECT 1;;SELECT 2;')).map((s) => s.text)).toEqual([
      'SELECT 1',
      'SELECT 2'
    ]);
  });

  it('empty, blank and comment-only source has no statement', async () => {
    for (const sql of ['', '   ', '-- only', '/* a */ ; ;']) {
      expect(await statementsOf(sql)).toEqual([]);
    }
  });

  it('CRLF line ends keep their place in both ranges', async () => {
    const sql = 'SELECT 1;\r\nSELECT 2;';
    const statements = await statementsOf(sql);
    expect(statements.map((s) => [s.startUtf16, s.endUtf16, s.text])).toEqual([
      [0, 8, 'SELECT 1'],
      [11, 19, 'SELECT 2']
    ]);
  });
});

describe('syntax errors', () => {
  it('a syntax error answers its position in UTF-16, after an emoji', async () => {
    // The error is at "1": code point 15, UTF-16 offset 16 (the emoji is two code units).
    const sql = 'SELECT 😀 SELEC 1';
    expect(await parsePostgresStatements(sql)).toEqual({
      ok: false,
      message: 'syntax error at or near "1"',
      positionUtf16: 16
    });
    expect(sql.slice(16)).toBe('1');
  });

  it('an error at the first character is at 0; U+FFFF is one code unit', async () => {
    expect(await parsePostgresStatements('SELEC 1')).toEqual({
      ok: false,
      message: 'syntax error at or near "SELEC"',
      positionUtf16: 0
    });
    const sql = "SELECT '\uFFFF' SELEC 1";
    const outcome = await parsePostgresStatements(sql);
    expect(outcome.ok ? -1 : outcome.positionUtf16).toBe(17);
    expect(sql.slice(17)).toBe('1');
  });

  it('a NUL character is refused at its place; no text after it goes unparsed', async () => {
    expect(await parsePostgresStatements('SELECT 1\0; DROP TABLE t')).toEqual({
      ok: false,
      message: 'The SQL text holds a NUL character.',
      positionUtf16: 8
    });
    const outcome = await parsePostgresStatements('SELECT 1;\0 DROP TABLE t');
    expect(outcome.ok ? -1 : outcome.positionUtf16).toBe(9);
  });

  it('an unpaired surrogate is refused at its place', async () => {
    for (const [sql, at] of [
      ['SELECT \uD800 1', 7],
      ['SELECT \uDC00', 7],
      ["SELECT '😀' || '\uD83D'", 16]
    ] as const) {
      expect(await parsePostgresStatements(sql)).toEqual({
        ok: false,
        message: 'The SQL text holds an unpaired UTF-16 surrogate.',
        positionUtf16: at
      });
    }
    // The control: a paired surrogate parses.
    expect((await parsePostgresStatements("SELECT '😀'")).ok).toBe(true);
  });

  it('a syntax error in a later statement fails the whole source', async () => {
    const outcome = await parsePostgresStatements('SELECT 1; SELEC 2');
    expect(outcome.ok).toBe(false);
  });

  it('codePointToUtf16 counts a surrogate pair as two code units', () => {
    expect(codePointToUtf16('a😀b🐘c', 0)).toBe(0);
    expect(codePointToUtf16('a😀b🐘c', 2)).toBe(3);
    expect(codePointToUtf16('a😀b🐘c', 4)).toBe(6);
    expect(codePointToUtf16('a😀b', 99)).toBe(4);
    expect(codePointToUtf16('é\r\nx', 3)).toBe(3);
  });
});

/**
 * The AST facts the classifier reads, checked against the pinned parser. Each row is
 * `[sql, facts]`; `facts` names the top node and the fields the allowlist reads.
 */
/** Whether `value` holds a `lockingClause` key at any depth. */
function holdsLock(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsLock);
  if (value === null || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) => key === 'lockingClause' || holdsLock(child));
}

function factsOf(statement: PostgresStatement): string {
  const body: any = (statement.stmt as Record<string, unknown>)[statement.node] ?? {};
  const parts = [statement.node];
  const relation = body.relation as { relpersistence?: string } | undefined;
  if (statement.node === 'CreateStmt') parts.push(`persistence=${relation?.relpersistence}`);
  for (const key of ['partspec', 'inhRelations', 'ofTypename', 'schemaElts', 'intoClause']) {
    if (body[key] !== undefined) parts.push(key);
  }
  const keys = ['concurrent', 'removeType', 'renameType', 'relationType', 'objtype', 'kind'];
  for (const key of [...keys, 'behavior']) {
    if (body[key] !== undefined) parts.push(`${key}=${body[key]}`);
  }
  if (body.lockingClause) parts.push('lockingClause');
  else if (holdsLock(body)) parts.push('nestedLockingClause');
  if (body.query) parts.push(`query=${Object.keys(body.query)[0]}`);
  if (body.onConflictClause) parts.push(`onConflict=${body.onConflictClause.action}`);
  if (body.options) {
    parts.push(
      `options=${body.options
        .map((option: any) => {
          const element = option.DefElem ?? option.ReturningOption;
          return element.defname ?? element.option;
        })
        .join(',')}`
    );
  }
  if (body.returningClause) {
    const options = (body.returningClause.options ?? []).map(
      (option: any) => option.ReturningOption.option
    );
    parts.push(`returning${options.length ? `(${options.join(',')})` : ''}`);
  }
  if (body.withClause) {
    parts.push(
      `ctes=${body.withClause.ctes
        .map((cte: any) => Object.keys(cte.CommonTableExpr.ctequery)[0])
        .join(',')}`
    );
  }
  if (body.cmds) {
    parts.push(`cmds=${body.cmds.map((cmd: any) => cmd.AlterTableCmd.subtype).join(',')}`);
  }
  return parts.join(' ');
}

const AST_FACTS: [string, string][] = [
  // read
  ['SELECT 1', 'SelectStmt'],
  ['VALUES (1)', 'SelectStmt'],
  ['TABLE t', 'SelectStmt'],
  ['SHOW search_path', 'VariableShowStmt'],
  ['EXPLAIN SELECT 1', 'ExplainStmt query=SelectStmt'],
  ['EXPLAIN (ANALYZE) SELECT 1', 'ExplainStmt query=SelectStmt options=analyze'],
  [
    'EXPLAIN (ANALYZE false, COSTS off) DELETE FROM t',
    'ExplainStmt query=DeleteStmt options=analyze,costs'
  ],
  // dml
  ['INSERT INTO t VALUES (1)', 'InsertStmt'],
  ['INSERT INTO t VALUES (1) ON CONFLICT DO NOTHING', 'InsertStmt onConflict=ONCONFLICT_NOTHING'],
  ['UPDATE t SET v = 1', 'UpdateStmt'],
  ['DELETE FROM t', 'DeleteStmt'],
  ['MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE', 'MergeStmt'],
  ['WITH u AS (UPDATE t SET v = 1 RETURNING *) SELECT * FROM u', 'SelectStmt ctes=UpdateStmt'],
  // The PostgreSQL 17 and 18 grammar parses; the server version gates it.
  [
    'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE RETURNING merge_action(), t.id',
    'MergeStmt returning'
  ],
  ['UPDATE t SET v = v + 1 RETURNING old.v, new.v', 'UpdateStmt returning'],
  [
    'UPDATE t SET v = 1 RETURNING WITH (OLD AS o) o.v',
    'UpdateStmt returning(RETURNING_OPTION_OLD)'
  ],
  // ddl: the allowed forms
  ['CREATE TABLE t (id int PRIMARY KEY)', 'CreateStmt persistence=p'],
  ['CREATE SCHEMA s', 'CreateSchemaStmt'],
  ['ALTER TABLE t ADD COLUMN c int', 'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_AddColumn'],
  ['ALTER TABLE t DROP COLUMN c', 'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_DropColumn'],
  [
    'ALTER TABLE t ALTER COLUMN c SET DEFAULT 1',
    'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_ColumnDefault'
  ],
  [
    'ALTER TABLE t ALTER COLUMN c DROP DEFAULT',
    'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_ColumnDefault'
  ],
  [
    'ALTER TABLE t ALTER COLUMN c SET NOT NULL',
    'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_SetNotNull'
  ],
  [
    'ALTER TABLE t ALTER COLUMN c DROP NOT NULL',
    'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_DropNotNull'
  ],
  [
    'ALTER TABLE t ALTER COLUMN c TYPE bigint',
    'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_AlterColumnType'
  ],
  [
    'ALTER TABLE t ADD CONSTRAINT k CHECK (c > 0) NOT VALID',
    'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_AddConstraint'
  ],
  ['ALTER TABLE t DROP CONSTRAINT k', 'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_DropConstraint'],
  [
    'ALTER TABLE t VALIDATE CONSTRAINT k',
    'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_ValidateConstraint'
  ],
  // For `RENAME TO`, `relationType` reads OBJECT_ACCESS_METHOD, the enum's zero value: there
  // `renameType` names the object. For `RENAME COLUMN`, `renameType` is OBJECT_COLUMN on a table,
  // a view or a foreign table alike, and only `relationType` names the relation.
  [
    'ALTER TABLE t RENAME TO u',
    'RenameStmt renameType=OBJECT_TABLE relationType=OBJECT_ACCESS_METHOD behavior=DROP_RESTRICT'
  ],
  [
    'ALTER TABLE t RENAME COLUMN a TO b',
    'RenameStmt renameType=OBJECT_COLUMN relationType=OBJECT_TABLE behavior=DROP_RESTRICT'
  ],
  ['CREATE INDEX i ON t (c)', 'IndexStmt'],
  ['DROP TABLE t', 'DropStmt removeType=OBJECT_TABLE behavior=DROP_RESTRICT'],
  ['DROP TABLE t CASCADE', 'DropStmt removeType=OBJECT_TABLE behavior=DROP_CASCADE'],
  ['DROP INDEX i', 'DropStmt removeType=OBJECT_INDEX behavior=DROP_RESTRICT'],
  ['DROP SCHEMA s', 'DropStmt removeType=OBJECT_SCHEMA behavior=DROP_RESTRICT'],
  ['TRUNCATE t', 'TruncateStmt behavior=DROP_RESTRICT'],
  ['TRUNCATE t CASCADE', 'TruncateStmt behavior=DROP_CASCADE'],
  ["COMMENT ON TABLE t IS 'x'", 'CommentStmt objtype=OBJECT_TABLE'],
  ["COMMENT ON COLUMN t.c IS 'x'", 'CommentStmt objtype=OBJECT_COLUMN'],
  ["COMMENT ON INDEX i IS 'x'", 'CommentStmt objtype=OBJECT_INDEX'],
  ["COMMENT ON SCHEMA s IS 'x'", 'CommentStmt objtype=OBJECT_SCHEMA'],
  // ddl: the forms the allowlist refuses, and the field that tells them apart
  ['CREATE TEMP TABLE t (id int)', 'CreateStmt persistence=t'],
  ['CREATE UNLOGGED TABLE t (id int)', 'CreateStmt persistence=u'],
  ['CREATE TABLE t (id int) PARTITION BY RANGE (id)', 'CreateStmt persistence=p partspec'],
  ['CREATE TABLE c () INHERITS (p)', 'CreateStmt persistence=p inhRelations'],
  ['CREATE TABLE t OF mytype', 'CreateStmt persistence=p ofTypename'],
  ['CREATE TABLE t AS SELECT 1', 'CreateTableAsStmt objtype=OBJECT_TABLE query=SelectStmt'],
  ['CREATE SCHEMA s CREATE TABLE t (id int)', 'CreateSchemaStmt schemaElts'],
  [
    'ALTER TABLE p ATTACH PARTITION c FOR VALUES FROM (1) TO (2)',
    'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_AttachPartition'
  ],
  [
    'ALTER TABLE p DETACH PARTITION c',
    'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_DetachPartition'
  ],
  ['ALTER TABLE t OWNER TO r', 'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_ChangeOwner'],
  [
    'ALTER INDEX i RENAME TO j',
    'RenameStmt renameType=OBJECT_INDEX relationType=OBJECT_ACCESS_METHOD behavior=DROP_RESTRICT'
  ],
  [
    'ALTER TABLE t RENAME CONSTRAINT a TO b',
    'RenameStmt renameType=OBJECT_TABCONSTRAINT relationType=OBJECT_ACCESS_METHOD behavior=DROP_RESTRICT'
  ],
  ['CREATE INDEX CONCURRENTLY i ON t (c)', 'IndexStmt concurrent=true'],
  [
    'DROP INDEX CONCURRENTLY i',
    'DropStmt concurrent=true removeType=OBJECT_INDEX behavior=DROP_RESTRICT'
  ],
  ['DROP VIEW v', 'DropStmt removeType=OBJECT_VIEW behavior=DROP_RESTRICT'],
  ["COMMENT ON VIEW v IS 'x'", 'CommentStmt objtype=OBJECT_VIEW'],
  // the statements the allowlist refuses outright
  ['SELECT 1 INTO t2', 'SelectStmt intoClause'],
  ['SELECT * FROM t FOR UPDATE', 'SelectStmt lockingClause'],
  ['CALL p()', 'CallStmt'],
  ['DO $$ BEGIN END $$', 'DoStmt'],
  ['COPY t TO STDOUT', 'CopyStmt'],
  ['PREPARE q AS SELECT 1', 'PrepareStmt query=SelectStmt'],
  ['EXECUTE q', 'ExecuteStmt'],
  ['SET search_path = s', 'VariableSetStmt kind=VAR_SET_VALUE'],
  ['RESET search_path', 'VariableSetStmt kind=VAR_RESET'],
  ['DISCARD ALL', 'DiscardStmt'],
  ['BEGIN', 'TransactionStmt kind=TRANS_STMT_BEGIN'],
  ['COMMIT', 'TransactionStmt kind=TRANS_STMT_COMMIT'],
  ['VACUUM t', 'VacuumStmt'],
  ['CREATE ROLE r', 'CreateRoleStmt'],
  ['GRANT SELECT ON t TO r', 'GrantStmt objtype=OBJECT_TABLE behavior=DROP_RESTRICT'],
  ['CREATE DATABASE d', 'CreatedbStmt'],
  ['CREATE EXTENSION hstore', 'CreateExtensionStmt'],
  // EXPLAIN's body, a lock below the top, MERGE in WITH, and the DDL on a
  // relation that is not a table, which the allowlist refuses
  ['EXPLAIN ANALYZE SELECT 1', 'ExplainStmt query=SelectStmt options=analyze'],
  ['EXPLAIN (ANALYZE 0) SELECT 1', 'ExplainStmt query=SelectStmt options=analyze'],
  ['EXPLAIN CREATE TABLE t AS SELECT 1', 'ExplainStmt query=CreateTableAsStmt'],
  [
    'WITH m AS (MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE RETURNING t.id) SELECT * FROM m',
    'SelectStmt ctes=MergeStmt'
  ],
  ['INSERT INTO t SELECT * FROM u FOR UPDATE', 'InsertStmt nestedLockingClause'],
  ['SELECT * FROM (SELECT * FROM t FOR SHARE) x', 'SelectStmt nestedLockingClause'],
  [
    'WITH c AS (SELECT * FROM t FOR UPDATE) SELECT * FROM c',
    'SelectStmt nestedLockingClause ctes=SelectStmt'
  ],
  [
    'ALTER VIEW v RENAME COLUMN a TO b',
    'RenameStmt renameType=OBJECT_COLUMN relationType=OBJECT_VIEW behavior=DROP_RESTRICT'
  ],
  [
    'ALTER MATERIALIZED VIEW m RENAME COLUMN a TO b',
    'RenameStmt renameType=OBJECT_COLUMN relationType=OBJECT_MATVIEW behavior=DROP_RESTRICT'
  ],
  [
    'ALTER FOREIGN TABLE f RENAME COLUMN a TO b',
    'RenameStmt renameType=OBJECT_COLUMN relationType=OBJECT_FOREIGN_TABLE behavior=DROP_RESTRICT'
  ],
  [
    'ALTER FOREIGN TABLE f ADD COLUMN c int',
    'AlterTableStmt objtype=OBJECT_FOREIGN_TABLE cmds=AT_AddColumn'
  ],
  [
    'ALTER VIEW v ALTER COLUMN c SET DEFAULT 1',
    'AlterTableStmt objtype=OBJECT_VIEW cmds=AT_ColumnDefault'
  ],
  [
    'ALTER VIEW v RENAME TO w',
    'RenameStmt renameType=OBJECT_VIEW relationType=OBJECT_ACCESS_METHOD behavior=DROP_RESTRICT'
  ]
];

describe('the AST facts of each statement kind', () => {
  it('each row parses to one statement with the pinned node and fields', async () => {
    const actual: [string, string][] = [];
    for (const [sql] of AST_FACTS) {
      const statements = await statementsOf(sql);
      expect({ sql, count: statements.length }).toEqual({ sql, count: 1 });
      actual.push([sql, factsOf(statements[0]!)]);
    }
    expect(actual).toEqual(AST_FACTS);
  });

  it('a statement in a transaction block parses as three statements', async () => {
    const statements = await statementsOf(
      'BEGIN; ALTER TABLE t ADD COLUMN c int; ALTER TABLE t RENAME COLUMN c TO d; COMMIT;'
    );
    expect(statements.map(factsOf)).toEqual([
      'TransactionStmt kind=TRANS_STMT_BEGIN',
      'AlterTableStmt objtype=OBJECT_TABLE cmds=AT_AddColumn',
      'RenameStmt renameType=OBJECT_COLUMN relationType=OBJECT_TABLE behavior=DROP_RESTRICT',
      'TransactionStmt kind=TRANS_STMT_COMMIT'
    ]);
  });
});

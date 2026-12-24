/**
 * The SQLite harness. The thing under test is the compiled sidecar: this script runs from source
 * and starts the built binary as a SQLite host process (`MONGHOUL_SQLITE_HOST=1`), so it proves
 * that the packaged binary opens, classes, reads and stops as
 * `tests/integration/providers/sqlite/sqliteGate.integration.test.ts` proves from source. `knip.jsonc` names
 * it as an entry.
 *
 *   bun scripts/harness/sqlite/harness.ts [binary]   # default: the host's `src-tauri/binaries` build
 *
 * It prints one JSON header line, then one line per check (`PASS name` or `FAIL name :: detail`),
 * and exits 1 when a check fails.
 */

import { Database } from 'bun:sqlite';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { QueryCancelledError } from '../../../src/sidecar/providers/run/abortReasons';
import type { SqliteLease } from '../../../src/sidecar/providers/sqlite/host/sqliteContexts';
import {
  SqliteHostEnded,
  SqliteHostFailure,
  SqliteHostProcess
} from '../../../src/sidecar/providers/sqlite/host/sqliteHostProcess';
import type {
  SqliteClassifyAnswer,
  SqliteOpenAnswer,
  SqliteQueryAnswer
} from '../../../src/sidecar/providers/sqlite/host/sqliteHostProtocol';
import { SqliteReads } from '../../../src/sidecar/providers/sqlite/run/sqliteReads';
import {
  sqliteColumnsOf,
  sqliteResultCell
} from '../../../src/sidecar/providers/sqlite/run/sqliteResult';
import {
  planSqliteRun,
  sqliteReasonsOf
} from '../../../src/sidecar/providers/sqlite/run/sqliteRunPlan';
import {
  SQLITE_REFUSALS,
  splitSqlite,
  sqliteStatementRefusal,
  sqliteStatementText
} from '../../../src/sidecar/providers/sqlite/statements/sqliteStatements';

const binaries = resolve(import.meta.dir, '../../../src-tauri/binaries');
const binary =
  process.argv[2] ??
  join(
    binaries,
    readdirSync(binaries).find(
      (name) =>
        name.startsWith('server-') && (process.platform !== 'win32' || name.endsWith('.exe'))
    ) ?? 'missing'
  );

let failures = 0;
const dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-harness-'));
const hosts: SqliteHostProcess[] = [];
const host = () => {
  // A compiled binary is started alone: its entry is not a source file.
  const started = SqliteHostProcess.start('compiled', binary);
  hosts.push(started);
  return started;
};

async function check(name: string, body: () => Promise<unknown>): Promise<void> {
  try {
    const detail = await body();
    console.log(`PASS ${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${name} :: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function expectEqual(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

console.log(
  JSON.stringify({ bun: Bun.version, platform: `${process.platform}-${process.arch}`, binary })
);

const file = join(dir, 'gate.db');

await check('create a new file and answer its facts', async () => {
  const started = host();
  const t0 = performance.now();
  const opened = await started.request<SqliteOpenAnswer>({
    op: 'open',
    path: file,
    mode: 'create',
    busyTimeoutMs: 1000
  });
  await started.request({
    op: 'run',
    sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER, b BLOB)',
    params: []
  });
  await started.request({
    op: 'run',
    sql: "INSERT INTO t (n, b) VALUES (9007199254740993, x'00ff')",
    params: []
  });
  return { version: opened.version, startMs: Math.round(performance.now() - t0) };
});

await check('class a statement from EXPLAIN', async () => {
  const started = host();
  await started.request({ op: 'open', path: file, mode: 'read-write', busyTimeoutMs: 0 });
  const classes: string[] = [];
  for (const sql of ['SELECT * FROM t', 'DELETE FROM t', 'PRAGMA journal_mode = wal', 'BEGIN']) {
    classes.push(
      (await started.request<SqliteClassifyAnswer>({ op: 'classify', sql })).statementClass
    );
  }
  expectEqual(classes, ['read', 'write', 'write', 'transaction']);
});

await check('read a 64-bit integer and a BLOB exactly', async () => {
  const started = host();
  await started.request({ op: 'open', path: file, mode: 'read-only', busyTimeoutMs: 0 });
  const answer = await started.request<SqliteQueryAnswer>({
    op: 'query',
    sql: 'SELECT n, b FROM t',
    params: [],
    cap: 10
  });
  expectEqual(answer.rows, [
    [
      { kind: 'integer', text: '9007199254740993' },
      { kind: 'blob', hex: '00ff', bytes: 2 }
    ]
  ]);
});

await check(
  'the splitter keeps a trigger body whole, and the host classes each statement',
  async () => {
    const script = [
      'CREATE TABLE audit (n INTEGER)',
      'CREATE TRIGGER t_audit AFTER INSERT ON t BEGIN INSERT INTO audit VALUES (1); UPDATE audit SET n = CASE WHEN n > 0 THEN n ELSE 0 END; END',
      "SELECT ';' FROM t"
    ].join(';\n');
    const split = splitSqlite(script);
    if (!split.ok) throw new Error(split.diagnostic.message);
    const statements = split.statements.map((statement) => sqliteStatementText(script, statement));
    expectEqual(statements.length, 3);
    const started = host();
    await started.request({ op: 'open', path: file, mode: 'read-write', busyTimeoutMs: 0 });
    await started.request({ op: 'run', sql: statements[0] as string, params: [] });
    const classes: string[] = [];
    for (const sql of statements.slice(1)) {
      classes.push(
        (await started.request<SqliteClassifyAnswer>({ op: 'classify', sql })).statementClass
      );
    }
    expectEqual(classes, ['write', 'read']);
  }
);

await check('a draft refuses ATTACH, BEGIN and an open PRAGMA by the host class', async () => {
  const started = host();
  await started.request({ op: 'open', path: file, mode: 'read-write', busyTimeoutMs: 0 });
  const refusals: (string | null)[] = [];
  const script = "ATTACH ':memory:' AS x; BEGIN; PRAGMA journal_mode = wal; SELECT * FROM t";
  const split = splitSqlite(script);
  if (!split.ok) throw new Error(split.diagnostic.message);
  for (const statement of split.statements) {
    const sql = sqliteStatementText(script, statement);
    const answer = await started.request<SqliteClassifyAnswer>({ op: 'classify', sql });
    refusals.push(sqliteStatementRefusal(statement, answer.statementClass));
  }
  expectEqual(refusals, [
    SQLITE_REFUSALS.attach,
    SQLITE_REFUSALS.transaction,
    SQLITE_REFUSALS.openPragma,
    null
  ]);
});

await check('a run plan takes the host class: a write, its command and its review', async () => {
  const started = host();
  await started.request({ op: 'open', path: file, mode: 'read-write', busyTimeoutMs: 0 });
  const classOf = async (sql: string) =>
    (await started.request<SqliteClassifyAnswer>({ op: 'classify', sql })).statementClass;
  const source = 'SELECT n FROM t;\nDELETE FROM t';
  const offsets = { selectionStart: 20, selectionEnd: 20, cursorOffset: 20 };
  const plan = await planSqliteRun(source, offsets, { explain: false, writes: true }, classOf);
  expectEqual(
    [plan.text, plan.facts, sqliteReasonsOf(plan).map((reason) => reason.code)],
    ['DELETE FROM t', { statementClass: 'dml', command: 'DELETE', destructive: true }, ['no-where']]
  );
});

await check(
  'a read maps to the shared result: a cut text keeps the length of the whole value',
  async () => {
    const started = host();
    await started.request({ op: 'open', path: file, mode: 'read-only', busyTimeoutMs: 0 });
    const answer = await started.request<SqliteQueryAnswer>({
      op: 'query',
      sql: "SELECT n, b, printf('%.2000000c', 'x') AS long FROM t",
      params: [],
      cap: 10
    });
    const columns = sqliteColumnsOf(answer.columns);
    const cells = (answer.rows[0] ?? []).map(sqliteResultCell);
    expectEqual(
      [
        columns.map((column) => column.category),
        cells[0],
        cells[1],
        (cells[2] as { originalBytes?: number }).originalBytes
      ],
      [
        ['integer', 'binary', 'other'],
        '9007199254740993',
        { kind: 'bytes', hex: '00ff', originalBytes: 2 },
        2000000
      ]
    );
  }
);

await check(
  'a read through SqliteReads stops at Stop: the host is killed and the run is cancelled',
  async () => {
    const started = host();
    await started.request({ op: 'open', path: file, mode: 'read-only', busyTimeoutMs: 0 });
    const lease: SqliteLease = {
      host: started,
      signal: new AbortController().signal,
      release: (kill = false) => {
        if (kill) started.kill();
      }
    };
    const reads = new SqliteReads({ lease: async () => lease });
    const stop = new AbortController();
    const pending = reads.run({
      operationId: 'harness',
      requestDigest: 'harness',
      target: {
        connectionId: 'harness',
        revision: 1,
        config: {
          version: 1,
          path: file,
          queryTimeoutMs: 30_000,
          resultCap: 100,
          accessMode: 'read-only'
        },
        password: undefined,
        sshPassword: undefined
      },
      text: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c',
      command: 'SELECT',
      resultLimit: 100,
      signal: stop.signal
    });
    await Bun.sleep(300);
    const before = performance.now();
    stop.abort(new QueryCancelledError('user'));
    const result = await pending;
    const stopMs = Math.round(performance.now() - before);
    expectEqual(
      [result.status, result.cancellation?.confirmation, stopMs < 2000],
      ['cancelled', 'server-confirmed', true]
    );
    return { stopMs };
  }
);

await check('the host binds values by name and by position', async () => {
  const started = host();
  await started.request({ op: 'open', path: file, mode: 'read-only', busyTimeoutMs: 0 });
  const named = await started.request<SqliteQueryAnswer>({
    op: 'query',
    sql: 'SELECT :a || $b AS joined',
    params: { ':a': 'x', $b: 7 },
    cap: 10
  });
  const numbered = await started.request<SqliteQueryAnswer>({
    op: 'query',
    sql: 'SELECT ?2 - ?1 AS diff',
    params: [1, 10],
    cap: 10
  });
  expectEqual(
    [named.rows[0], numbered.rows[0]],
    [[{ kind: 'text', text: 'x7' }], [{ kind: 'integer', text: '9' }]]
  );
});

await check('a read-only file refuses a write', async () => {
  const started = host();
  await started.request({ op: 'open', path: file, mode: 'read-only', busyTimeoutMs: 0 });
  try {
    await started.request({ op: 'run', sql: 'DELETE FROM t', params: [] });
  } catch (error) {
    if (error instanceof SqliteHostFailure && error.code.startsWith('SQLITE_READONLY')) return;
    throw error;
  }
  throw new Error('the write ran');
});

await check(
  'a kill stops a long write, and the file stays whole with the write rolled back',
  async () => {
    const started = host();
    await started.request({ op: 'open', path: file, mode: 'read-write', busyTimeoutMs: 0 });
    const write = started.request({
      op: 'run',
      sql: 'INSERT INTO t (n) WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 50000000) SELECT x FROM c',
      params: []
    });
    await Bun.sleep(400);
    const t0 = performance.now();
    started.kill();
    try {
      await write;
      throw new Error('the write finished');
    } catch (error) {
      if (!(error instanceof SqliteHostEnded)) throw error;
    }
    const stopMs = Math.round(performance.now() - t0);
    const db = new Database(file);
    const integrity = db.query('PRAGMA integrity_check').get();
    const rows = db.query('SELECT count(*) AS n FROM t').get();
    db.close();
    expectEqual([integrity, rows], [{ integrity_check: 'ok' }, { n: 1 }]);
    return { stopMs };
  }
);

for (const started of hosts) started.kill();
await Promise.all(hosts.map((started) => started.ended));
rmSync(dir, { recursive: true, force: true });
process.exit(failures > 0 ? 1 : 0);

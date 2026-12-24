import { describe, expect, it } from 'bun:test';
import { SQLITE_BARE_PARAMETER_TEXT } from '@shared/providers/sqlite/sqliteParameters';
import { SQLITE_EXPLAIN_PREFIX } from '@shared/providers/sqlite/sqlitePlan';
import {
  SqlSelectionError,
  StatementNotSupportedError
} from '@sidecar/providers/providerUnavailable';
import {
  planSqliteRun,
  sqliteReasonsOf,
  sqliteReviewReasons
} from '@sidecar/providers/sqlite/run/sqliteRunPlan';
import type { SqliteStatementClass } from '@sidecar/providers/sqlite/statements/sqliteClassify';
import {
  SQLITE_REFUSALS,
  splitSqlite
} from '@sidecar/providers/sqlite/statements/sqliteStatements';
import { rejection } from '@tests/helpers/rejection';

/**
 * The plan of a SQLite run: the statement at the caret, the host's class, the refusals, the
 * command, the shared class and the review reasons. The host is a stub here; the SQLite harness
 * classes on the compiled host.
 */

const classes = (answer: SqliteStatementClass) => {
  const asked: string[] = [];
  const classOf = async (sql: string) => {
    asked.push(sql);
    return answer;
  };
  return { asked, classOf };
};

const caret = (at: number) => ({ selectionStart: at, selectionEnd: at, cursorOffset: at });

const reasons = (sql: string) => {
  const split = splitSqlite(sql);
  if (!split.ok || !split.statements[0]) throw new Error('no statement');
  return sqliteReviewReasons(split.statements[0]);
};

describe('planSqliteRun', () => {
  it('plans the statement under the caret with the host class of its own text', async () => {
    const host = classes('read');
    const source = 'SELECT 1;\nSELECT * FROM t';
    const plan = await planSqliteRun(
      source,
      caret(14),
      { explain: false, writes: false },
      host.classOf
    );
    expect(host.asked).toEqual(['SELECT * FROM t']);
    expect(plan).toMatchObject({
      text: 'SELECT * FROM t',
      sourceStartUtf16: 10,
      sourceEndUtf16: 25,
      prefixUtf16: 0,
      facts: { statementClass: 'read', command: 'SELECT', destructive: false },
      hostClass: 'read',
      reviewReasons: []
    });
  });

  it('names a write dml or ddl by its verb, a WITH by the verb after its tables', async () => {
    const plan = (sql: string) =>
      planSqliteRun(sql, caret(0), { explain: false, writes: true }, classes('write').classOf);
    expect((await plan('INSERT INTO t VALUES (1)')).facts).toMatchObject({
      statementClass: 'dml',
      command: 'INSERT'
    });
    expect((await plan('CREATE TABLE u (a)')).facts).toMatchObject({
      statementClass: 'ddl',
      command: 'CREATE'
    });
    expect(
      (await plan('WITH x AS (SELECT 1) DELETE FROM t WHERE id IN (SELECT * FROM x)')).facts
    ).toMatchObject({ statementClass: 'dml', command: 'DELETE', destructive: false });
  });

  it('refuses a write where writes are off, a refusal of a draft and a bound value', async () => {
    const off = { explain: false, writes: false };
    expect(
      await rejection(planSqliteRun('DELETE FROM t', caret(0), off, classes('write').classOf))
    ).toMatchObject({
      reason: 'write-not-available'
    });
    expect(
      await rejection(planSqliteRun('BEGIN', caret(0), off, classes('transaction').classOf))
    ).toMatchObject({
      message: SQLITE_REFUSALS.transaction
    });
    const host = classes('read');
    expect(await rejection(planSqliteRun('SELECT ?1', caret(0), off, host.classOf))).toBeInstanceOf(
      StatementNotSupportedError
    );
    expect(host.asked).toEqual([]);
  });

  it('refuses no statement or an unclosed string before the host is asked', async () => {
    const host = classes('read');
    const off = { explain: false, writes: false };
    expect(await rejection(planSqliteRun('  ', caret(0), off, host.classOf))).toBeInstanceOf(
      SqlSelectionError
    );
    expect(await rejection(planSqliteRun("SELECT 'x", caret(3), off, host.classOf))).toMatchObject({
      code: 'PARSE_ERROR'
    });
    expect(host.asked).toEqual([]);
  });

  it('Explain puts EXPLAIN QUERY PLAN before any statement, a write too, and never runs it', async () => {
    const plan = await planSqliteRun(
      'DELETE FROM t',
      caret(0),
      { explain: true, writes: false },
      classes('write').classOf
    );
    expect(plan).toMatchObject({
      text: `${SQLITE_EXPLAIN_PREFIX}DELETE FROM t`,
      prefixUtf16: SQLITE_EXPLAIN_PREFIX.length,
      facts: { statementClass: 'read', command: 'EXPLAIN', destructive: false }
    });
    expect(
      await rejection(
        planSqliteRun(
          'EXPLAIN SELECT 1',
          caret(0),
          { explain: true, writes: false },
          classes('read').classOf
        )
      )
    ).toMatchObject({ reason: 'explain-not-available' });
  });
});

describe('sqliteReasonsOf', () => {
  it('labels each reason of a planned write for the confirm', async () => {
    const plan = await planSqliteRun(
      'DELETE FROM t',
      caret(0),
      { explain: false, writes: true },
      classes('write').classOf
    );
    expect(plan.facts.destructive).toBe(true);
    expect(sqliteReasonsOf(plan)).toEqual([{ code: 'no-where', label: 'every row (no WHERE)' }]);
  });
});

describe('a bare ? in a later statement', () => {
  it('is refused when the window numbers it otherwise; ?N and a name run', async () => {
    const host = classes('read');
    const parameters = [
      { name: '?1', typeOid: null, text: 'first' },
      { name: '?2', typeOid: null, text: 'second' }
    ];
    const source = 'SELECT ? AS v;\nSELECT ? AS w';
    const error = await rejection<StatementNotSupportedError>(
      planSqliteRun(
        source,
        caret(source.length),
        { explain: false, writes: false, parameters },
        host.classOf
      )
    );
    expect(error.message).toBe(SQLITE_BARE_PARAMETER_TEXT);
    // The first statement numbers as the window does.
    const first = await planSqliteRun(
      source,
      caret(3),
      { explain: false, writes: false, parameters },
      host.classOf
    );
    expect(first.bind).toEqual(parameters.slice(0, 1));
    const numbered = 'SELECT ? AS v;\nSELECT ?2 AS w';
    const second = await planSqliteRun(
      numbered,
      caret(numbered.length),
      { explain: false, writes: false, parameters },
      host.classOf
    );
    expect(second.bind).toEqual(parameters.slice(1));
  });
});

describe('sqliteReviewReasons', () => {
  it('a DELETE or UPDATE with no WHERE or a constant one changes every row', () => {
    expect(reasons('DELETE FROM t')).toEqual(['no-where']);
    expect(reasons('DELETE FROM t WHERE 1')).toEqual(['no-where']);
    expect(reasons('UPDATE t SET a = 1 WHERE TRUE RETURNING *')).toEqual(['no-where']);
    expect(reasons("DELETE FROM t WHERE abs(-1) = 1 AND 'a' LIKE 'a'")).toEqual(['no-where']);
    expect(reasons('DELETE FROM t WHERE id = 1')).toEqual([]);
    expect(reasons('UPDATE t SET a = (SELECT 1 WHERE 1) WHERE "id" > 2')).toEqual([]);
  });

  it('a condition that compares a column with itself, or has such an OR branch, is constant', () => {
    expect(reasons('DELETE FROM t WHERE a = a')).toEqual(['no-where']);
    expect(reasons('DELETE FROM t WHERE "a" >= "a" AND 1')).toEqual(['no-where']);
    expect(reasons('UPDATE t SET b = 1 WHERE id = 3 OR lower(a) IS lower(a)')).toEqual([
      'no-where'
    ]);
    expect(reasons('DELETE FROM t WHERE a = b')).toEqual([]);
    expect(reasons('DELETE FROM t WHERE a <> a')).toEqual([]);
    expect(reasons('DELETE FROM t WHERE id = 3 AND a = a')).toEqual([]);
    expect(reasons('DELETE FROM t WHERE a BETWEEN 1 AND 2')).toEqual([]);
  });

  it('DROP, ALTER TABLE ... DROP COLUMN and VACUUM need a review; ADD COLUMN does not', () => {
    expect(reasons('DROP TABLE t')).toEqual(['drop']);
    expect(reasons('ALTER TABLE t DROP COLUMN a')).toEqual(['drop-column']);
    expect(reasons('ALTER TABLE t ADD COLUMN b')).toEqual([]);
    expect(reasons('VACUUM')).toEqual(['vacuum']);
    expect(reasons('INSERT INTO t VALUES (1)')).toEqual([]);
  });
});

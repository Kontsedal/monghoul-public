import { describe, expect, it } from 'bun:test';
import {
  EXPLAIN_ANALYZE,
  EXPLAIN_ANALYZE_PREFIX,
  EXPLAIN_ESTIMATE,
  EXPLAIN_PREFIX,
  postgresqlExplainPrefix
} from '@shared/providers/postgresql/postgresqlPlan';
import { WRITE_NOT_AVAILABLE_TEXT } from '@shared/providers/sql/sqlAnalysis';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import {
  PARAMETERS_NOT_HERE_TEXT,
  PARAMETERS_ZERO_TEXT,
  parametersGapText,
  parametersMissingText,
  paramNumbersOf,
  planPostgresqlRun,
  runPolicyOf
} from '@sidecar/providers/postgresql/contract/postgresqlRunPlan';
import { selectPostgresqlStatement } from '@sidecar/providers/postgresql/statements/postgresqlAnalysis';
import {
  SqlSelectionError,
  StatementNotSupportedError
} from '@sidecar/providers/providerUnavailable';

/**
 * The run plan with writes: a write passes where the caller allows writes, and a destructive one
 * carries its flag for the route's review.
 */

const plan = (text: string, writes: boolean, explain = false) =>
  planPostgresqlRun(
    selectPostgresqlStatement,
    text,
    { selectionStart: 0, selectionEnd: text.length, cursorOffset: 0 },
    { explain, parameters: [], writes }
  );

async function refusal(text: string, writes: boolean, explain = false) {
  try {
    await plan(text, writes, explain);
  } catch (error) {
    if (error instanceof StatementNotSupportedError) return error;
    throw error;
  }
  throw new Error(`${text} was not refused`);
}

describe('the run plan', () => {
  it('a write passes where writes run, with its class and command in the policy', async () => {
    const insert = await plan('INSERT INTO t (id) VALUES (1)', true);
    expect(insert.text).toBe('INSERT INTO t (id) VALUES (1)');
    expect(runPolicyOf(insert, 'user', 3)).toMatchObject({
      statementClass: 'dml',
      command: 'INSERT',
      mode: 'cursor',
      requestRevision: 3
    });
    const ddl = await plan('CREATE TABLE made (x integer)', true);
    expect(runPolicyOf(ddl, 'user').statementClass).toBe('ddl');
    expect(
      (await plan('UPDATE t SET v = 1 WHERE id = 1', true)).picked.classification
    ).toMatchObject({ statementClass: 'dml', requiresDestructiveReview: false });
  });

  it('a write is refused where writes do not run', async () => {
    expect((await refusal('DELETE FROM t WHERE id = 1', false)).message).toBe(
      WRITE_NOT_AVAILABLE_TEXT
    );
    // A read runs either way.
    expect((await plan('SELECT 1', false)).text).toBe('SELECT 1');
  });

  it('a destructive write plans with its flag; the route asks for its review', async () => {
    for (const text of [
      'DELETE FROM t',
      'UPDATE t SET v = 1',
      'TRUNCATE t',
      'DROP TABLE t',
      'ALTER TABLE t DROP COLUMN c',
      'ALTER TABLE t ALTER COLUMN c TYPE bigint',
      'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE'
    ]) {
      const planned = await plan(text, true);
      expect([text, runPolicyOf(planned, 'user').destructive]).toEqual([text, true]);
      // A review the route did not consume is not a review.
      expect(runPolicyOf(planned, 'user').reviewed).toBe(false);
      expect(runPolicyOf(planned, 'user', 1, true).reviewed).toBe(true);
    }
  });
});

describe("Explain's prefix", () => {
  it('a read takes EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) and runs as a read, in the read transaction', async () => {
    expect(EXPLAIN_ANALYZE_PREFIX).toBe('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ');
    for (const text of ['SELECT * FROM t', 'WITH c AS (SELECT 1) SELECT * FROM c', 'VALUES (1)']) {
      const planned = await plan(text, false, true);
      expect(planned.text).toBe(`${EXPLAIN_ANALYZE_PREFIX}${text}`);
      expect(planned.prefixUtf16).toBe(EXPLAIN_ANALYZE_PREFIX.length);
      // The source place is the statement's, without the prefix.
      expect([planned.sourceStartUtf16, planned.sourceEndUtf16]).toEqual([0, text.length]);
      expect(runPolicyOf(planned, 'user')).toMatchObject({
        statementClass: 'read',
        command: 'EXPLAIN',
        mode: 'cursor',
        destructive: false
      });
    }
  });

  it('a data change takes the plain EXPLAIN (FORMAT JSON): ANALYZE would run the write', async () => {
    expect(EXPLAIN_PREFIX).toBe('EXPLAIN (FORMAT JSON) ');
    for (const text of [
      'DELETE FROM t',
      'UPDATE t SET v = 1 WHERE id = 1',
      'INSERT INTO t (id) VALUES (1)',
      'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d'
    ]) {
      // A plain EXPLAIN is a read, so it runs where writes do not.
      const planned = await plan(text, false, true);
      expect(planned.text).toBe(`${EXPLAIN_PREFIX}${text}`);
      expect(planned.prefixUtf16).toBe(EXPLAIN_PREFIX.length);
      expect(runPolicyOf(planned, 'user')).toMatchObject({
        statementClass: 'read',
        command: 'EXPLAIN',
        destructive: false
      });
    }
  });

  it("a tab's read names its place for its result; an Explain and a run outside a tab do not", async () => {
    const source = 'SELECT 1; SELECT 2';
    const offsets = { selectionStart: 10, selectionEnd: 10, cursorOffset: 12 };
    const options = { parameters: [], writes: false };
    const read = await planPostgresqlRun(selectPostgresqlStatement, source, offsets, {
      ...options,
      explain: false
    });
    expect(runPolicyOf(read, 'user', 4).place).toEqual({
      sourceStartUtf16: 10,
      sourceEndUtf16: 18
    });
    expect(runPolicyOf(read, 'mcp').place).toBeUndefined();
    const plan = await planPostgresqlRun(selectPostgresqlStatement, source, offsets, {
      ...options,
      explain: true
    });
    expect(runPolicyOf(plan, 'user', 4).place).toBeUndefined();
  });

  it('an Estimate request takes the plain EXPLAIN for a read too, so the read does not run', async () => {
    const text = 'SELECT * FROM t';
    const planned = await planPostgresqlRun(
      selectPostgresqlStatement,
      text,
      { selectionStart: 0, selectionEnd: text.length, cursorOffset: 0 },
      { explain: true, request: EXPLAIN_ESTIMATE, parameters: [], writes: false }
    );
    expect(planned.text).toBe(`${EXPLAIN_PREFIX}${text}`);
    expect(planned.prefixUtf16).toBe(EXPLAIN_PREFIX.length);
    // With no Explain, the request changes nothing.
    const run = await planPostgresqlRun(
      selectPostgresqlStatement,
      text,
      { selectionStart: 0, selectionEnd: text.length, cursorOffset: 0 },
      { explain: false, request: EXPLAIN_ESTIMATE, parameters: [], writes: false }
    );
    expect(run.text).toBe(text);
    expect(run.prefixUtf16).toBe(0);
  });

  it('the prefix sits before a statement in the middle of the source', async () => {
    const source = 'SELECT 1;\n  SELECT * FROM t  ;';
    const planned = await planPostgresqlRun(
      selectPostgresqlStatement,
      source,
      { selectionStart: 14, selectionEnd: 14, cursorOffset: 14 },
      { explain: true, parameters: [], writes: false }
    );
    const statement = source.slice(planned.sourceStartUtf16, planned.sourceEndUtf16);
    expect(statement.trim()).toBe('SELECT * FROM t');
    expect(planned.text).toBe(`${EXPLAIN_ANALYZE_PREFIX}${statement}`);
  });

  it('the plan names its Explain request, and the window rebuilds the prefix from it', async () => {
    const read = await plan('SELECT 1', false, true);
    expect(read.explain).toEqual(EXPLAIN_ANALYZE);
    const write = await plan('DELETE FROM t WHERE id = 1', false, true);
    expect(write.explain).toEqual(EXPLAIN_ESTIMATE);
    const estimate = await planPostgresqlRun(
      selectPostgresqlStatement,
      'SELECT 1',
      { selectionStart: 0, selectionEnd: 8, cursorOffset: 0 },
      { explain: true, request: EXPLAIN_ESTIMATE, parameters: [], writes: false }
    );
    expect(estimate.explain).toEqual(EXPLAIN_ESTIMATE);
    for (const [planned, text] of [
      [read, 'SELECT 1'],
      [write, 'DELETE FROM t WHERE id = 1'],
      [estimate, 'SELECT 1']
    ] as const) {
      const prefix = postgresqlExplainPrefix(planned.explain!);
      expect(`${prefix}${text}`).toBe(planned.text);
      expect(prefix.length).toBe(planned.prefixUtf16);
    }
    // A Run names no request, and the policy carries the plan's to the executor.
    expect((await plan('SELECT 1', false)).explain).toBeUndefined();
    expect(runPolicyOf(read, 'user', 1).explain).toEqual(EXPLAIN_ANALYZE);
    expect(runPolicyOf(await plan('SELECT 1', false), 'user', 1)).not.toHaveProperty('explain');
  });

  it('Explain of an EXPLAIN, of DDL and of SHOW stays refused', async () => {
    for (const text of ['EXPLAIN ANALYZE SELECT 1', 'CREATE TABLE x (a int)', 'SHOW search_path']) {
      expect([text, (await refusal(text, true, true)).reason]).toEqual([
        text,
        'explain-not-available'
      ]);
    }
  });
});

describe('the plan facts, the policy mode and the refusals the route shows', () => {
  it('a DDL statement has the facts of a DDL', async () => {
    expect((await plan('CREATE TABLE made (x integer)', true)).facts).toMatchObject({
      statementClass: 'ddl',
      command: 'CREATE TABLE'
    });
    expect((await plan('INSERT INTO t (id) VALUES (1)', true)).facts.statementClass).toBe('dml');
    expect((await plan('SELECT 1', true)).facts.statementClass).toBe('read');
  });

  describe('bound values', () => {
    const planWith = (
      text: string,
      parameters: SqlRequest['parameters'],
      over: { explain?: boolean; selection?: [number, number] } = {}
    ) =>
      planPostgresqlRun(
        selectPostgresqlStatement,
        text,
        {
          selectionStart: over.selection?.[0] ?? 0,
          selectionEnd: over.selection?.[1] ?? text.length,
          cursorOffset: 0
        },
        { explain: over.explain === true, parameters, writes: true }
      );
    const named = (values: Record<string, string | null>): SqlRequest['parameters'] =>
      Object.entries(values).map(([name, text]) => ({ name, typeOid: null, text }));
    const reasonOf = async (promise: Promise<unknown>) => {
      try {
        await promise;
      } catch (error) {
        expect(error).toBeInstanceOf(StatementNotSupportedError);
        return {
          reason: (error as StatementNotSupportedError).reason,
          message: (error as Error).message
        };
      }
      throw new Error('not refused');
    };

    it('binds $1 to the highest in order, each by its name; the text keeps its $n', async () => {
      const plan = await planWith('SELECT $2::int, $1, $2', named({ '2': '41', '1': 'a' }));
      expect(plan.text).toBe('SELECT $2::int, $1, $2');
      expect(plan.bind).toEqual([
        { name: '1', typeOid: null, text: 'a' },
        { name: '2', typeOid: null, text: '41' }
      ]);
    });

    it('takes a list with no names by place, and NULL as NULL', async () => {
      const plan = await planWith('SELECT $1, $2', [
        { typeOid: null, text: '5' },
        { typeOid: 23, text: null }
      ]);
      expect(plan.bind).toEqual([
        { name: '1', typeOid: null, text: '5' },
        { name: '2', typeOid: null, text: null }
      ]);
    });

    it('sends no saved value the statement does not use', async () => {
      expect((await planWith('SELECT 1', named({ '1': 'x' }))).bind).toEqual([]);
      expect((await planWith('SELECT $1', named({ '1': 'x', '2': 'y' }))).bind).toEqual([
        { name: '1', typeOid: null, text: 'x' }
      ]);
    });

    it('a $n in a string, a quoted name or a comment is no parameter', async () => {
      expect((await planWith(`SELECT '$1', "$2" -- $3`, [])).bind).toEqual([]);
    });

    it('refuses a missing value, a gap and too many, and names them', async () => {
      expect(await reasonOf(planWith('SELECT $1, $2, $3', named({ '1': 'a' })))).toEqual({
        reason: 'parameters-missing',
        message: parametersMissingText(['$2', '$3'])
      });
      expect(parametersMissingText(['$2', '$3'])).toBe('Enter a value for $2 and $3.');
      expect(parametersMissingText(['$1', '$2', '$3', '$4', '$5', '$6', '$7'])).toBe(
        'Enter a value for $1, $2, $3, $4, $5 and 2 more.'
      );
      expect(await reasonOf(planWith('SELECT $1, $3', named({ '1': 'a', '3': 'c' })))).toEqual({
        reason: 'parameters-gap',
        message: parametersGapText(2, 3)
      });
      expect((await reasonOf(planWith('SELECT $101', []))).reason).toBe('parameters-too-many');
    });

    it('Explain binds the same values; a selection binds its statement only', async () => {
      const explain = await planWith('SELECT $1::int', named({ '1': '7' }), { explain: true });
      expect(explain.prefixUtf16).toBeGreaterThan(0);
      expect(explain.bind).toEqual([{ name: '1', typeOid: null, text: '7' }]);
      const text = 'SELECT $1;\nSELECT 2;';
      const second = text.indexOf('SELECT 2');
      expect((await planWith(text, [], { selection: [second, text.length] })).bind).toEqual([]);
    });

    it('a DDL or a function body with $n takes no value', async () => {
      const writer = (text: string) =>
        planPostgresqlRun(
          selectPostgresqlStatement,
          text,
          { selectionStart: 0, selectionEnd: text.length, cursorOffset: 0 },
          { explain: false, parameters: named({ '1': '1' }), writes: true }
        );
      for (const text of [
        'CREATE VIEW v AS SELECT $1::int AS x',
        'ALTER TABLE t ALTER COLUMN c SET DEFAULT $1',
        'CREATE TABLE x (c int DEFAULT $1)',
        'CREATE INDEX i ON t (c) WHERE c > $1',
        'ALTER TABLE t ADD CONSTRAINT k CHECK (c > $1)'
      ]) {
        expect({ text, ...(await reasonOf(writer(text))) }).toEqual({
          text,
          reason: 'parameters-not-here',
          message: PARAMETERS_NOT_HERE_TEXT
        });
      }
      // A refused statement never asks for a value: the class comes first.
      const fn = await reasonOf(
        planWith('CREATE FUNCTION f(int) RETURNS int LANGUAGE sql RETURN $1 + 1', [])
      );
      expect(fn.reason).not.toBe('parameters-missing');
      expect(fn.reason).not.toBe('parameters-not-here');
      // MERGE, a CTE, a subquery and EXPLAIN of a DML take values.
      expect((await writer('WITH a AS (SELECT $1::int AS x) SELECT x FROM a')).bind).toHaveLength(
        1
      );
      expect((await writer('SELECT * FROM (SELECT $1::int) s')).bind).toHaveLength(1);
      expect((await writer('UPDATE t SET c = $1 WHERE id = 7')).bind).toHaveLength(1);
    });

    it('$0 is refused; a short list by place is missing; $100 binds', async () => {
      expect(await reasonOf(planWith('SELECT $0', []))).toEqual({
        reason: 'parameters-zero',
        message: PARAMETERS_ZERO_TEXT
      });
      expect(
        await reasonOf(planWith('SELECT $1, $2', [{ typeOid: null, text: '1' }]))
      ).toMatchObject({ reason: 'parameters-missing', message: 'Enter a value for $2.' });
      const hundred = Array.from({ length: 100 }, (_, i) => `$${i + 1}`).join(', ');
      const values = Array.from({ length: 100 }, (_, i) => ({ typeOid: null, text: String(i) }));
      expect((await planWith(`SELECT ${hundred}`, values)).bind).toHaveLength(100);
    });

    it('reads the $n numbers from the parser tree', () => {
      expect(
        [
          ...paramNumbersOf({
            a: [{ ParamRef: { number: 2 } }, { b: { ParamRef: { number: 1 } } }]
          })
        ].sort()
      ).toEqual([1, 2]);
    });
  });

  it('SHOW runs in the show mode and any other statement in the cursor mode', async () => {
    expect(runPolicyOf(await plan('SHOW search_path', false), 'user').mode).toBe('show');
    expect(runPolicyOf(await plan('SELECT 1', false), 'user').mode).toBe('cursor');
  });

  it("a refused selection keeps the parser's message, or names its reason", async () => {
    const refusedWith = (diagnostic: { message: string } | undefined) =>
      planPostgresqlRun(
        (async () => ({
          state: 'refused',
          reasonCode: 'PARSE_ERROR',
          ...(diagnostic ? { diagnostic } : {})
        })) as never,
        'SELEC 1',
        { selectionStart: 0, selectionEnd: 0, cursorOffset: 0 },
        { explain: false, parameters: [], writes: true }
      );
    const withMessage = await refusedWith({ message: 'syntax error at or near "SELEC"' }).catch(
      (error: unknown) => error
    );
    expect(withMessage).toBeInstanceOf(SqlSelectionError);
    expect((withMessage as Error).message).toBe('syntax error at or near "SELEC"');
    const bare = await refusedWith(undefined).catch((error: unknown) => error);
    expect((bare as Error).message).toContain('PARSE_ERROR');
  });
});

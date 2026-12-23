import { describe, expect, it } from 'bun:test';
import {
  POSTGRESQL_EXPLAIN_OPTIONS,
  postgresqlExplainRequestFor,
  postgresqlExplainVersionRefusal,
  unknownExplainOptionText
} from '@shared/providers/postgresql/postgresqlExplainOptions';
import {
  EXPLAIN_ANALYZE,
  EXPLAIN_ESTIMATE,
  postgresqlExplainPrefix
} from '@shared/providers/postgresql/postgresqlPlan';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { planPostgresqlRun } from '@sidecar/providers/postgresql/contract/postgresqlRunPlan';
import { versionGateOf } from '@sidecar/providers/postgresql/run/postgresqlExecutor';
import { selectPostgresqlStatement } from '@sidecar/providers/postgresql/statements/postgresqlAnalysis';
import { parsePostgresStatements } from '@sidecar/providers/postgresql/statements/postgresqlParser';
import { StatementNotSupportedError } from '@sidecar/providers/providerUnavailable';

/**
 * PostgreSQL's Explain options: the request the window wants, checked against the list, the prefix
 * built from the list's own words, the data change that always gets the estimate, and the version
 * gate of each option on PostgreSQL 12, 13, 15, 17 and 18.
 */

const analyze = (...options: string[]): SqlExplainRequest => ({
  mode: 'analyze',
  options: ['ANALYZE', ...options]
});
const estimate = (...options: string[]): SqlExplainRequest => ({ mode: 'estimate', options });

const plan = (text: string, request?: SqlExplainRequest) =>
  planPostgresqlRun(
    selectPostgresqlStatement,
    text,
    { selectionStart: 0, selectionEnd: text.length, cursorOffset: 0 },
    { explain: true, ...(request ? { request } : {}), parameters: [], writes: false }
  );

async function refusalOf(text: string, request: SqlExplainRequest) {
  try {
    await plan(text, request);
  } catch (error) {
    if (error instanceof StatementNotSupportedError) return error;
    throw error;
  }
  throw new Error(`${JSON.stringify(request)} was not refused`);
}

/** The refusal text of the run's version gate for the planned text on a server. */
async function gateOf(request: SqlExplainRequest, serverVersion: number) {
  const planned = await plan('SELECT 1', request);
  return versionGateOf(planned.picked.statement)(serverVersion);
}

describe('the request and its prefix', () => {
  it('with no request, a read takes ANALYZE and BUFFERS and a data change the estimate', async () => {
    expect((await plan('SELECT 1')).explain).toEqual(EXPLAIN_ANALYZE);
    expect((await plan('DELETE FROM t WHERE id = 1')).explain).toEqual(EXPLAIN_ESTIMATE);
  });

  it('each option goes into the prefix in its own words, in the list order, FORMAT JSON last', async () => {
    const cases: Array<[SqlExplainRequest, string]> = [
      [analyze('BUFFERS'), 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '],
      [analyze('VERBOSE'), 'EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) '],
      [analyze('SETTINGS'), 'EXPLAIN (ANALYZE, SETTINGS, FORMAT JSON) '],
      [analyze('WAL'), 'EXPLAIN (ANALYZE, WAL, FORMAT JSON) '],
      [analyze('TIMING OFF'), 'EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) '],
      [analyze('SERIALIZE'), 'EXPLAIN (ANALYZE, SERIALIZE, FORMAT JSON) '],
      [analyze('MEMORY'), 'EXPLAIN (ANALYZE, MEMORY, FORMAT JSON) '],
      [estimate('BUFFERS'), 'EXPLAIN (BUFFERS, FORMAT JSON) '],
      [
        estimate('VERBOSE', 'SETTINGS', 'MEMORY'),
        'EXPLAIN (VERBOSE, SETTINGS, MEMORY, FORMAT JSON) '
      ],
      [estimate(), 'EXPLAIN (FORMAT JSON) '],
      // Out of order and twice: the list's order, once.
      [
        analyze('MEMORY', 'WAL', 'BUFFERS', 'WAL'),
        'EXPLAIN (ANALYZE, BUFFERS, WAL, MEMORY, FORMAT JSON) '
      ],
      // The mode says ANALYZE: the word alone in an estimate's options adds nothing.
      [{ mode: 'estimate', options: ['ANALYZE', 'VERBOSE'] }, 'EXPLAIN (VERBOSE, FORMAT JSON) ']
    ];
    for (const [request, prefix] of cases) {
      const planned = await plan('SELECT 1', request);
      expect([request, planned.text]).toEqual([request, `${prefix}SELECT 1`]);
      expect(postgresqlExplainPrefix(planned.explain!)).toBe(prefix);
      expect(planned.prefixUtf16).toBe(prefix.length);
    }
    // Every option of the list has a case.
    const named = cases.flatMap(([request]) => request.options);
    for (const option of POSTGRESQL_EXPLAIN_OPTIONS) expect(named).toContain(option.name);
  });

  it('an option that is not on the list is refused, and nothing of its text is sent', async () => {
    for (const word of ['GENERIC_PLAN', 'FORMAT TEXT', 'COSTS', 'BUFFERS); DROP TABLE t; --']) {
      const error = await refusalOf('SELECT 1', analyze(word));
      expect([error.reason, error.message]).toEqual([
        'explain-option',
        unknownExplainOptionText(word)
      ]);
    }
  });

  it('an option that measures a run is refused in an estimate', async () => {
    for (const word of ['WAL', 'TIMING OFF', 'SERIALIZE']) {
      const error = await refusalOf('SELECT 1', estimate(word));
      expect(error.reason).toBe('explain-option');
      expect(error.message).toContain('needs Analyze');
    }
  });

  it('a data change always gets the estimate, and loses the options that measure a run', async () => {
    for (const text of [
      'DELETE FROM t WHERE id = 1',
      'UPDATE t SET v = 1 WHERE id = 1',
      'INSERT INTO t (id) VALUES (1)',
      'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d'
    ]) {
      const planned = await plan(
        text,
        analyze('BUFFERS', 'VERBOSE', 'SETTINGS', 'WAL', 'TIMING OFF', 'SERIALIZE', 'MEMORY')
      );
      expect([text, planned.explain]).toEqual([
        text,
        { mode: 'estimate', options: ['VERBOSE', 'SETTINGS', 'MEMORY'] }
      ]);
      expect(planned.text).toBe(`EXPLAIN (VERBOSE, SETTINGS, MEMORY, FORMAT JSON) ${text}`);
      // The text classifies as a plain EXPLAIN: a read that runs nothing.
      expect(planned.picked.classification).toMatchObject({ statementClass: 'read' });
    }
    // An estimate the user asked for keeps its BUFFERS.
    expect(postgresqlExplainRequestFor(estimate('BUFFERS'), 'dml')).toEqual({
      request: estimate('BUFFERS'),
      estimateOfWrite: false
    });
    expect(postgresqlExplainRequestFor(analyze('BUFFERS'), 'dml')).toEqual({
      request: EXPLAIN_ESTIMATE,
      estimateOfWrite: true
    });
  });
});

describe("the options' version gate", () => {
  // Each option on 12, 13, 15, 17 and 18: null runs, a text refuses before dispatch.
  const versions = [120000, 130000, 150000, 170000, 180000] as const;
  const table: Array<[SqlExplainRequest, number]> = [
    [analyze('BUFFERS'), 0],
    [analyze('VERBOSE'), 0],
    [analyze('TIMING OFF'), 0],
    [analyze('SETTINGS'), 120000],
    [analyze('WAL'), 130000],
    [analyze('SERIALIZE'), 170000],
    [analyze('MEMORY'), 170000],
    [estimate('BUFFERS'), 130000],
    [estimate('SETTINGS'), 120000],
    [estimate('MEMORY'), 170000]
  ];

  it('refuses an option below its version and runs it from there', async () => {
    for (const [request, since] of table) {
      for (const version of versions) {
        const refused = await gateOf(request, version);
        expect([request, version, refused === null]).toEqual([request, version, version >= since]);
      }
    }
  });

  it('names the option and the version it needs', async () => {
    expect(await gateOf(analyze('SERIALIZE'), 150000)).toBe(
      'EXPLAIN option SERIALIZE needs PostgreSQL 17 or later.'
    );
    expect(await gateOf(analyze('WAL'), 120000)).toBe(
      'EXPLAIN option WAL needs PostgreSQL 13 or later.'
    );
    expect(await gateOf(estimate('BUFFERS'), 120000)).toBe(
      'EXPLAIN option BUFFERS without ANALYZE needs PostgreSQL 13 or later.'
    );
    expect(await gateOf(estimate('MEMORY'), 160000)).toBe(
      'EXPLAIN option MEMORY needs PostgreSQL 17 or later.'
    );
  });

  it('a typed EXPLAIN takes the same gate, by the parse tree', async () => {
    const parsed = await parsePostgresStatements('EXPLAIN (ANALYZE, SERIALIZE) SELECT 1');
    if (!parsed.ok) throw new Error(parsed.message);
    expect(versionGateOf(parsed.statements[0]!)(160000)).toBe(
      'EXPLAIN option SERIALIZE needs PostgreSQL 17 or later.'
    );
    expect(postgresqlExplainVersionRefusal(['analyse', 'buffers'], 120000)).toBeNull();
    expect(postgresqlExplainVersionRefusal(['buffers'], 120000)).toEqual({
      feature: 'EXPLAIN option BUFFERS without ANALYZE',
      minimumVersion: 130000
    });
  });
});

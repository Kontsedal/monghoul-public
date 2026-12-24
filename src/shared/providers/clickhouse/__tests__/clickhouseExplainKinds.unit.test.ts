import { describe, expect, it } from 'bun:test';
import {
  CLICKHOUSE_ANALYZE_UNKNOWN_TEXT,
  CLICKHOUSE_ANALYZE_UNSUPPORTED_TEXT,
  CLICKHOUSE_EXPLAIN_KINDS,
  CLICKHOUSE_EXPLAIN_PLAN,
  clickhouseExplainKindOf,
  UNKNOWN_CLICKHOUSE_EXPLAIN_TEXT
} from '@shared/providers/clickhouse/clickhouseExplain';
import { CLICKHOUSE_EXPLAIN_PREFIX } from '@shared/providers/clickhouse/clickhousePlan';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { clickhouseSqlRun } from '@sidecar/providers/clickhouse/run/clickhouseSqlAdapter';
import { planClickhouseRun } from '@sidecar/providers/clickhouse/statements/clickhouseStatements';
import { StatementNotSupportedError } from '@sidecar/providers/providerUnavailable';

/**
 * ClickHouse's Explain kinds: Plan, Analyze, Pipeline and Syntax, each with its own prefix; a
 * request that names none of them is refused; only a Plan reads `EXPLAIN ESTIMATE`; Analyze runs
 * only where the probe answered `supported`.
 */

const caret = { selectionStart: 0, selectionEnd: 0, cursorOffset: 0 };
const plan = (request?: SqlExplainRequest) =>
  planClickhouseRun('SELECT number FROM numbers(10)', caret, {
    explain: true,
    ...(request ? { request } : {}),
    parameters: []
  });

describe('the kinds of a ClickHouse Explain', () => {
  it('each kind puts its own prefix and names its request; none is a Plan', () => {
    expect(plan()).toMatchObject({
      text: `${CLICKHOUSE_EXPLAIN_PREFIX}SELECT number FROM numbers(10)`,
      explain: CLICKHOUSE_EXPLAIN_PLAN
    });
    const prefixes: Record<string, string> = {
      PLAN: CLICKHOUSE_EXPLAIN_PREFIX,
      ANALYZE: 'EXPLAIN ANALYZE ',
      PIPELINE: 'EXPLAIN PIPELINE ',
      SYNTAX: 'EXPLAIN SYNTAX '
    };
    for (const entry of CLICKHOUSE_EXPLAIN_KINDS) {
      const planned = plan(entry.request);
      expect([entry.kind, planned.text, planned.prefixUtf16, planned.explain]).toEqual([
        entry.kind,
        `${prefixes[entry.kind]}SELECT number FROM numbers(10)`,
        prefixes[entry.kind]!.length,
        entry.request
      ]);
      expect(planned.facts).toEqual({
        statementClass: 'read',
        command: 'EXPLAIN',
        destructive: false
      });
    }
    // An older result's request with no option is a Plan.
    expect(clickhouseExplainKindOf({ mode: 'estimate', options: [] })?.kind).toBe('PLAN');
  });

  it('a request that names no kind, or a kind in the other mode, is refused', () => {
    for (const request of [
      { mode: 'estimate', options: ['ANALYZE'] },
      { mode: 'analyze', options: ['PLAN'] },
      { mode: 'estimate', options: ['PLAN', 'PIPELINE'] },
      { mode: 'estimate', options: ['AST'] },
      { mode: 'estimate', options: ['BUFFERS'] }
    ] as SqlExplainRequest[]) {
      let error: unknown;
      try {
        plan(request);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(StatementNotSupportedError);
      expect((error as StatementNotSupportedError).message).toBe(UNKNOWN_CLICKHOUSE_EXPLAIN_TEXT);
    }
  });

  it('only a Plan reads EXPLAIN ESTIMATE; every kind names its request in the policy', () => {
    const run = clickhouseSqlRun({
      profile: async () => ({}) as never,
      run: async () => ({}) as never
    });
    for (const entry of CLICKHOUSE_EXPLAIN_KINDS) {
      const policy: Record<string, unknown> = { ...run.policyOf(plan(entry.request), 'user', 3) };
      expect([entry.kind, policy['estimate'] !== undefined, policy['explain']]).toEqual([
        entry.kind,
        entry.kind === 'PLAN',
        entry.request
      ]);
      // An Explain names no statement for the lookups.
      expect(policy['statement']).toBeUndefined();
    }
  });

  it('Analyze runs only where the probe answered supported', async () => {
    const analyze = plan({ mode: 'analyze', options: ['ANALYZE'] });
    const answers: Array<['supported' | 'unsupported' | 'unknown' | Error, string | null]> = [
      ['supported', null],
      ['unsupported', CLICKHOUSE_ANALYZE_UNSUPPORTED_TEXT],
      ['unknown', CLICKHOUSE_ANALYZE_UNKNOWN_TEXT],
      [new Error('The profile is gone'), CLICKHOUSE_ANALYZE_UNKNOWN_TEXT]
    ];
    for (const [answer, refusal] of answers) {
      const asked: string[] = [];
      const run = clickhouseSqlRun({
        profile: async () => ({}) as never,
        run: async () => ({}) as never,
        explainAnalyzeSupport: async (connectionId) => {
          asked.push(connectionId);
          if (answer instanceof Error) throw answer;
          return answer;
        }
      });
      expect(await run.explainRefusal?.('ch-1', analyze)).toBe(refusal);
      expect(asked).toEqual(['ch-1']);
      // A Plan asks nothing.
      expect(await run.explainRefusal?.('ch-1', plan())).toBeNull();
      expect(asked).toEqual(['ch-1']);
    }
    // A build with no probe runs no Analyze.
    const bare = clickhouseSqlRun({
      profile: async () => ({}) as never,
      run: async () => ({}) as never
    });
    expect(await bare.explainRefusal?.('ch-1', analyze)).toBe(CLICKHOUSE_ANALYZE_UNSUPPORTED_TEXT);
  });
});

import {
  defaultExplainChoice,
  EXPLAIN_MENU_TEXT,
  type ExplainMenuItem,
  explainMenuOf,
  needsVersionText
} from '@renderer/workspace/providers/sql/sqlExplainMenu';
import { CLICKHOUSE_EXPLAIN_PLAN } from '@shared/providers/clickhouse/clickhouseExplain';
import { EXPLAIN_ANALYZE } from '@shared/providers/postgresql/postgresqlPlan';
import type { SqlExplainRequest, SqlExplainSupport } from '@shared/providers/sql/sqlExplain';
import { describe, expect, it } from 'vitest';

/**
 * The Explain menu as data: each row's state for a choice and a server, and the choice a click on
 * it makes.
 */

const rowsOf = (choice: SqlExplainRequest, support: SqlExplainSupport | null = null) =>
  new Map(
    explainMenuOf('postgresql', choice, support)
      .flatMap((section) => section.items)
      .map((item): [string, ExplainMenuItem] => [item.id, item])
  );

describe("PostgreSQL's Explain menu", () => {
  it('has the mode and every option, with the default choice ANALYZE and BUFFERS', () => {
    expect(defaultExplainChoice('postgresql')).toEqual(EXPLAIN_ANALYZE);
    const sections = explainMenuOf('postgresql', EXPLAIN_ANALYZE, null);
    expect(
      sections.map((section) => [section.title, section.items.map((item) => item.label)])
    ).toEqual([
      ['Mode', ['Estimate', 'Analyze']],
      [
        'Options',
        [
          'Buffers',
          'Verbose',
          'Settings',
          'WAL',
          'Row counts only',
          'Serialization',
          'Planner memory'
        ]
      ]
    ]);
    const rows = rowsOf(EXPLAIN_ANALYZE);
    expect(rows.get('mode-analyze')).toMatchObject({
      checked: true,
      hint: EXPLAIN_MENU_TEXT.analyzeHint
    });
    expect(rows.get('mode-estimate')).toMatchObject({
      checked: false,
      hint: EXPLAIN_MENU_TEXT.estimateHint
    });
    expect(rows.get('option-buffers')?.checked).toBe(true);
    // With no server version known, every option works in Analyze.
    expect([...rows.values()].filter((row) => row.disabledReason !== undefined)).toEqual([]);
  });

  it('turns off the options that measure a run in an estimate', () => {
    const rows = rowsOf({ mode: 'estimate', options: ['BUFFERS'] });
    for (const id of ['option-wal', 'option-timing', 'option-serialize']) {
      expect([id, rows.get(id)?.disabledReason]).toEqual([id, EXPLAIN_MENU_TEXT.needsAnalyze]);
    }
    expect(rows.get('option-memory')?.disabledReason).toBeUndefined();
  });

  it('turns off an option the server does not have, with the version it needs', () => {
    const on12 = rowsOf({ mode: 'estimate', options: [] }, { serverVersion: 120005 });
    expect(on12.get('option-buffers')?.disabledReason).toBe(needsVersionText(130000, 120005));
    expect(on12.get('option-settings')?.disabledReason).toBeUndefined();
    const on15 = rowsOf(EXPLAIN_ANALYZE, { serverVersion: 150004 });
    expect(on15.get('option-serialize')?.disabledReason).toBe(
      'Needs PostgreSQL 17. This server runs 15.'
    );
    expect(on15.get('option-memory')?.disabledReason).toBe(
      'Needs PostgreSQL 17. This server runs 15.'
    );
    expect(on15.get('option-wal')?.disabledReason).toBeUndefined();
    const on18 = rowsOf(EXPLAIN_ANALYZE, { serverVersion: 180006 });
    expect([...on18.values()].filter((row) => row.disabledReason !== undefined)).toEqual([]);
  });

  it('a click makes the next choice: a mode keeps only the options that work in it', () => {
    const choice: SqlExplainRequest = {
      mode: 'analyze',
      options: ['ANALYZE', 'BUFFERS', 'WAL', 'TIMING OFF']
    };
    const rows = rowsOf(choice, { serverVersion: 120005 });
    // On 12, BUFFERS needs ANALYZE too: Estimate keeps none of the three.
    expect(rows.get('mode-estimate')?.next).toEqual({ mode: 'estimate', options: [] });
    expect(rowsOf(choice).get('mode-estimate')?.next).toEqual({
      mode: 'estimate',
      options: ['BUFFERS']
    });
    // On 12 WAL is off too, so a toggle drops it.
    expect(rows.get('option-verbose')?.next).toEqual({
      mode: 'analyze',
      options: ['ANALYZE', 'BUFFERS', 'VERBOSE', 'TIMING OFF']
    });
    // An option toggles in the list order.
    const anyServer = rowsOf(choice);
    expect(anyServer.get('option-verbose')?.next).toEqual({
      mode: 'analyze',
      options: ['ANALYZE', 'BUFFERS', 'VERBOSE', 'WAL', 'TIMING OFF']
    });
    expect(anyServer.get('option-wal')?.next).toEqual({
      mode: 'analyze',
      options: ['ANALYZE', 'BUFFERS', 'TIMING OFF']
    });
    // A chosen option the server lacks shows off and goes from the next choice.
    const on15 = rowsOf(
      { mode: 'analyze', options: ['ANALYZE', 'SERIALIZE'] },
      { serverVersion: 150004 }
    );
    expect(on15.get('option-serialize')?.checked).toBe(false);
    expect(on15.get('option-buffers')?.next).toEqual({
      mode: 'analyze',
      options: ['ANALYZE', 'BUFFERS']
    });
  });
});

describe("ClickHouse's Explain menu", () => {
  const labels = (choice: SqlExplainRequest, support: SqlExplainSupport | null) =>
    explainMenuOf('clickhouse', choice, support)[0]!.items.map((item) => [
      item.label,
      item.checked,
      item.disabledReason ?? null
    ]);

  it('lists Analyze only after the probe passed', () => {
    expect(defaultExplainChoice('clickhouse')).toEqual(CLICKHOUSE_EXPLAIN_PLAN);
    expect(labels(CLICKHOUSE_EXPLAIN_PLAN, null)).toEqual([
      ['Plan', true, null],
      ['Pipeline', false, null],
      ['Syntax', false, null]
    ]);
    expect(
      labels(CLICKHOUSE_EXPLAIN_PLAN, { serverVersion: null, analyze: 'unknown' })
    ).toHaveLength(3);
    expect(labels(CLICKHOUSE_EXPLAIN_PLAN, { serverVersion: null, analyze: 'supported' })).toEqual([
      ['Plan', true, null],
      ['Analyze', false, null],
      ['Pipeline', false, null],
      ['Syntax', false, null]
    ]);
  });

  it('a saved Analyze shows, and says so when the server has none', () => {
    const analyze: SqlExplainRequest = { mode: 'analyze', options: ['ANALYZE'] };
    expect(labels(analyze, null)[1]).toEqual(['Analyze', true, null]);
    expect(labels(analyze, { serverVersion: null, analyze: 'unsupported' })[1]).toEqual([
      'Analyze',
      true,
      EXPLAIN_MENU_TEXT.analyzeUnsupported
    ]);
    // An older result's request with no option is a Plan.
    expect(labels({ mode: 'estimate', options: [] }, null)[0]).toEqual(['Plan', true, null]);
  });
});

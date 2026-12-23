import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { applyOperationEvent, resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  type ResultOutcome,
  resultOutcome
} from '@renderer/features/sqlQuery/resultArea/providerQuery.result';
import { createProviderScript } from '@renderer/features/sqlQuery/resultArea/providerQuery.script';
import type { RunRequest, RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { SqlResult, SqlScriptStep } from '@shared/providers/sql/sqlResult';
import type { SqlScriptOnError } from '@shared/providers/sql/sqlScript';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * The script state of a SQL draft: the tab row of a script's result, its default tab, the kept grid
 * it shows, the progress of a running script, the steps' places and Retry.
 */

const grid = (operationId: string): SqlResult => ({
  version: 1,
  providerId: 'postgresql',
  operationId,
  requestDigest: 'd',
  status: 'success',
  executedAt: 'x',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  resultLimit: 1000,
  statementClass: 'read'
});

const step = (index: number, patch: Partial<SqlScriptStep> = {}): SqlScriptStep => ({
  index,
  sourceStartUtf16: index * 10,
  sourceEndUtf16: index * 10 + 8,
  command: 'SELECT',
  status: 'success',
  executionTimeMs: 2,
  ...patch
});

const summary = (
  operationId: string,
  steps: SqlScriptStep[],
  patch: Partial<SqlResult> = {}
): SqlResult => ({
  ...grid(operationId),
  requestRevision: 4,
  statement: { sourceStartUtf16: 0, sourceEndUtf16: 28 },
  script: {
    steps,
    results: steps
      .filter((s) => s.result !== undefined)
      .map((s) => grid(`${operationId}-${s.index}`))
  },
  ...patch
});

function setup(first: SqlResult | null, options: { transactions?: boolean } = {}) {
  const outcome = signal<ResultOutcome>(resultOutcome(first ?? undefined));
  const previous = signal(false);
  const runningOperation = signal<string | undefined>(undefined);
  const requests: RunRequest[] = [];
  const reveals: Array<[number, number]> = [];
  const choices = signal<ReadonlyMap<string, SqlScriptOnError>>(new Map());
  const once = signal<ReadonlySet<string>>(new Set());
  const transactions = signal(options.transactions ?? true);
  const runs = {
    scriptOnError: choices,
    setScriptOnError: (tabId: string, onError: SqlScriptOnError) =>
      choices.set(new Map(choices.peek()).set(tabId, onError)),
    manualCommit: once,
    setManualCommit: (tabId: string, on: boolean) => {
      const next = new Set(once.peek());
      if (on) next.add(tabId);
      else next.delete(tabId);
      once.set(next);
    },
    execute: async (_tabId: string, request: RunRequest = {}) => {
      requests.push(request);
      return 'ran' as const;
    }
  } as unknown as RunSubmissions;
  const host = defineController((ctx) =>
    createProviderScript(ctx, {
      tabId: 't1',
      outcome,
      previous,
      runs,
      runningOperation,
      transactions
    })
  );
  const deps = {
    editorBuffer: {
      revealSqlRange: (_id: string, start: number, end: number) => {
        reveals.push([start, end]);
        return true;
      }
    }
  };
  const c = createTestController(host, { deps: deps as never, props: undefined as never });
  const show = (result: SqlResult) => outcome.set(resultOutcome(result));
  return { s: c.api, show, previous, runningOperation, requests, reveals, transactions, runs };
}

afterEach(() => resetOperationsFeed());

describe('the script state of a draft', () => {
  it('a plain read is no script; Statements is its tab', () => {
    const { s } = setup(grid('op-1'));
    expect(s.isScript.peek()).toBe(false);
    expect(s.activeTab.peek()).toBe('statements');
    expect(s.shown.peek()).toBeNull();
  });

  it('a success opens on its first grid; a pick of a tab holds for that summary only', () => {
    const { s, show } = setup(
      summary('op-1', [step(0, { result: 0, rowCount: 1 }), step(1), step(2, { result: 1 })])
    );
    expect(s.isScript.peek()).toBe(true);
    expect(s.tabs.peek().map((t) => t.id)).toEqual(['statements', 'result:0', 'result:1']);
    expect(s.activeTab.peek()).toBe('result:0');
    expect(s.shown.peek()?.operationId).toBe('op-1-0');
    s.selectTab('result:1');
    expect(s.shown.peek()?.operationId).toBe('op-1-2');
    s.selectTab('statements');
    expect(s.shown.peek()).toBeNull();
    show(summary('op-2', [step(0, { result: 0 })]));
    expect(s.activeTab.peek()).toBe('result:0');
  });

  it('a failure opens on Statements, and its kept grids stay reachable', () => {
    const { s } = setup(
      summary('op-1', [step(0, { result: 0 }), step(1, { status: 'error' })], {
        status: 'error',
        error: { code: 'QUERY_FAILED', message: 'Statement 2 of the script: no', retryable: false }
      })
    );
    expect(s.isScript.peek()).toBe(true);
    expect(s.activeTab.peek()).toBe('statements');
    expect(s.counts.peek()).toBe('1 of 2 statements succeeded, 1 failed');
    s.selectTab('result:0');
    expect(s.shown.peek()?.operationId).toBe('op-1-0');
  });

  it('shows the progress of the running script once its row reported', () => {
    const { s, runningOperation } = setup(null);
    runningOperation.set('op-s');
    const row = (progress: number | null, progressDescription: string) =>
      ({
        id: 'op-s',
        kind: 'query',
        status: 'running',
        progress,
        title: 'Script on shop',
        progressDescription,
        createdAt: new Date().toISOString(),
        cancellable: true
      }) as never;
    applyOperationEvent(
      { type: 'operation:started', payload: { operation: row(null, 'Running') } },
      0
    );
    expect(s.progress.peek()).toBeNull();
    applyOperationEvent(
      { type: 'operation:updated', payload: { operation: row(16, 'Statement 3 of 12') } },
      1
    );
    expect(s.progress.peek()).toBe('Statement 3 of 12');
  });

  it("selects a step's statement while the draft is unchanged, and not after an edit", () => {
    const { s, previous, reveals } = setup(summary('op-1', [step(0), step(1)]));
    expect(s.goToStep(1)).toBe(true);
    expect(reveals).toEqual([[10, 18]]);
    previous.set(true);
    expect(s.linkable.peek()).toBe(false);
    expect(s.goToStep(0)).toBe(false);
    expect(reveals).toHaveLength(1);
  });

  it("Retry runs the script of its place, or the editor's after an edit; On error is per tab", async () => {
    const { s, previous, requests } = setup(summary('op-1', [step(0)]));
    await s.retry();
    previous.set(true);
    await s.retry();
    await s.run();
    expect(requests).toEqual([
      { script: true, statement: { startUtf16: 0, endUtf16: 28, requestRevision: 4 } },
      { script: true },
      { script: true }
    ]);
    expect(s.onError.peek()).toBe('stop');
    s.setOnError('continue');
    expect(s.onError.peek()).toBe('continue');
  });

  it('Retry refuses a script whose write is unknown', async () => {
    const { s: script, requests } = setup(
      summary('op-1', [step(0, { status: 'unknown', writeOutcome: 'unknown' })], {
        status: 'error',
        error: { code: 'SCRIPT_WRITE_UNKNOWN', message: 'not confirmed', retryable: false }
      })
    );
    expect(await script.retry()).toBe('notRun');
    expect(requests).toEqual([]);
  });
});

describe('a script in one transaction: the tab in Manual commit', () => {
  it('is per tab, and its On error is Stop whatever the tab chose', () => {
    const { s, runs } = setup(null);
    s.setOnError('continue');
    expect(s.transaction.peek()).toBe(false);
    runs.setManualCommit('t1', true);
    expect(s.transaction.peek()).toBe(true);
    expect(s.onError.peek()).toBe('stop');
    runs.setManualCommit('t1', false);
    expect(s.onError.peek()).toBe('continue');
  });

  it('is off on an engine that runs none, whatever the tab chose', () => {
    const { runs, s, transactions } = setup(null);
    runs.setManualCommit('t1', true);
    transactions.set(false);
    expect(s.transaction.peek()).toBe(false);
  });
});

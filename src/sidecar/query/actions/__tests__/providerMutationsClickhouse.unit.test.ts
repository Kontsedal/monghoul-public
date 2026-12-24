import { describe, expect, it } from 'bun:test';
import { ClickhouseMutations } from '@sidecar/providers/clickhouse/writes/clickhouseMutations';
import { PostgresqlMutations } from '@sidecar/providers/postgresql/writes/postgresqlMutations';
import {
  createProviderMutationsRouter,
  type SqlMutationInput
} from '@sidecar/query/actions/providerMutations';
import { createCallerFactory } from '@sidecar/trpc';
import { FINGERPRINT, SNAPSHOT, update, v } from '@tests/helpers/app/clickhouseGridBatch';
import { rejection } from '@tests/helpers/rejection';

/**
 * The grid routes take the engine of the tab's connection: a ClickHouse tab prepares in
 * ClickHouse's store, applies a `row-changes` request of ClickHouse with its limit of 50, and keeps
 * its pending count there; PostgreSQL's store stays untouched.
 */

function setup(options: { provider?: string; tab?: unknown } = {}) {
  const runs: SqlMutationInput[] = [];
  const postgresql = new PostgresqlMutations({
    snapshots: { snapshot: () => undefined },
    fingerprint: async () => null
  });
  const clickhouse = new ClickhouseMutations({
    snapshots: { snapshot: (id) => (id === 'read1' ? SNAPSHOT : undefined) },
    tableFacts: async () => ({ fingerprint: FINGERPRINT, bytes: 0 })
  });
  const profile = {
    id: 'ch1',
    writeProtection: false,
    target: { revision: 3, config: { queryTimeoutMs: 1000 } }
  };
  const router = createProviderMutationsRouter({
    workspaceModel: {
      getTab: async () =>
        (options.tab ?? {
          type: 'provider-query',
          connectionId: 'ch1',
          result: { operationId: 'read1' }
        }) as never
    },
    providerOf: async () => options.provider ?? 'clickhouse',
    edits: { view: () => ({ editable: false, refusal: 'capture' }) },
    currentRevision: () => null,
    mutations: postgresql,
    clickhouse: {
      edits: { view: () => ({ editable: false, refusal: 'engine' }) },
      currentRevision: () => 3,
      mutations: clickhouse,
      apply: {
        protectionOf: async () => ({ name: 'ch', writeProtected: false }),
        profile: async () => profile,
        run: async (input) => {
          runs.push(input);
          clickhouse.release(input.request.mutationId);
          return {
            state: 'completed',
            operationId: input.operationId,
            status: 'success',
            result: {}
          } as never;
        },
        receiptOf: () => null
      }
    }
  });
  return { caller: createCallerFactory(router)({}), runs, postgresql, clickhouse };
}

const change = update('t0', { note: v('x') });

describe('a ClickHouse tab', () => {
  it('prepares and applies through ClickHouse', async () => {
    const t = setup();
    const p = await t.caller.prepare({
      tabId: 'tab1',
      operationId: 'read1',
      snapshotId: 'snap',
      changes: [change]
    });
    expect(p.relation).toEqual({ schema: 'shop', name: 'items' });
    expect(p.connectionName).toBe('ch');
    const answer = await t.caller.applyBatch({
      tabId: 'tab1',
      previewId: p.previewId,
      expectedDigest: p.digest,
      operationId: 'A'
    });
    expect(answer.status).toBe('success');
    expect(t.runs.map((run) => [run.request.providerId, run.request.kind])).toEqual([
      ['clickhouse', 'row-changes']
    ]);
    expect(t.runs[0]?.executionOptions.resultLimit).toBe(50);
    expect(t.runs[0]?.publication).toBe('mutation-receipt');
    // A second apply of the same preview under another ID is refused.
    const again = await rejection(
      t.caller.applyBatch({
        tabId: 'tab1',
        previewId: p.previewId,
        expectedDigest: p.digest,
        operationId: 'B'
      })
    );
    expect((again as { cause?: { code?: string } }).cause?.code).toBe('MUTATION_CONSUMED');
  });

  it('answers its edit facts from ClickHouse', async () => {
    const t = setup();
    const state = await t.caller.editState({ tabId: 'tab1', operationId: 'read1' });
    expect(state).toEqual({ editable: false, refusal: 'engine' });
  });

  it('keeps the pending count in its own store, and 0 in the others', async () => {
    const t = setup();
    t.postgresql.setPending('tab1', 4);
    await t.caller.setPending({ tabId: 'tab1', count: 2 });
    expect(t.clickhouse.pendingCount('tab1')).toBe(2);
    expect(t.postgresql.pendingCount('tab1')).toBe(0);
  });

  it("a MongoDB query tab's staged count goes to the first store, which a tab close reads", async () => {
    // A MongoDB result's staged edits (`resultViewer.staging.ts`) report through the same route;
    // the tab's engine is not a SQL one, so the count stays in PostgreSQL's store.
    const t = setup({ tab: { type: 'query', connectionId: 'mongo1' } });
    t.clickhouse.setPending('tab1', 5);
    await t.caller.setPending({ tabId: 'tab1', count: 3 });
    expect(t.postgresql.pendingCount('tab1')).toBe(3);
    expect(t.clickhouse.pendingCount('tab1')).toBe(0);
    await t.caller.setPending({ tabId: 'tab1', count: 0 });
    expect(t.postgresql.pendingCount('tab1')).toBe(0);
  });

  it('discards the preview of every store', async () => {
    const t = setup();
    const p = await t.caller.prepare({
      tabId: 'tab1',
      operationId: 'read1',
      snapshotId: 'snap',
      changes: [change]
    });
    await t.caller.discard({ tabId: 'tab1' });
    expect(t.clickhouse.prepared('tab1', p.previewId)).toBeUndefined();
  });

  it('has no snapshot for a connection of an engine with no grid edits', async () => {
    const t = setup({ provider: 'mongodb' });
    const error = await rejection(
      t.caller.prepare({
        tabId: 'tab1',
        operationId: 'read1',
        snapshotId: 'snap',
        changes: [change]
      })
    );
    expect((error as { cause?: { code?: string } }).cause?.code).toBe('EDIT_SNAPSHOT_EXPIRED');
  });
});

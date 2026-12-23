import { describe, expect, it } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { ProviderTabResults } from '@sidecar/providers/run/providerTabResults';
import {
  type ExecutorOutcome,
  type QueryExecutor,
  QueryRunCoordinator
} from '@sidecar/providers/run/queryRunCoordinator';

// A result store fails on both publication tries. The write committed, so the run must still
// answer its committed outcome and not throw.
describe('a committed write whose publication fails twice', () => {
  it('answers its outcome', async () => {
    const tabResults: ProviderTabResults<{ outcome: string }> = {
      setExecuting: async () => {},
      setResult: async () => {
        throw new Error('result store down');
      }
    };
    const operations = new OperationsModel();
    const coordinator = new QueryRunCoordinator({
      workspaceModel: {} as never,
      operationsModel: operations
    });
    const executor: QueryExecutor<any, any, any, ExecutorOutcome<{ outcome: string }>> = {
      providerId: 'test-write',
      describe: () => ({ title: 'Write', progress: 'Writing' }),
      digest: () => 'd',
      refuse: () => undefined,
      tabResults,
      refusalResult: () => ({ outcome: 'refused' }),
      failedResult: () => ({ outcome: 'failed' }),
      isWrite: () => true,
      storesDocuments: () => true,
      async execute(_input, ctx) {
        ctx.committing();
        return { status: 'success', result: { outcome: 'committed' } };
      },
      logStart: (run: any) => ({
        providerId: 'test-write',
        origin: run.origin,
        target: { kind: 'saved', version: 1, profileId: 'p', label: 'W' }
      }),
      logFinish: async (_i, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
      track: () => {}
    };
    coordinator.register(executor);
    let answer: unknown;
    try {
      answer = await coordinator.run({
        operationId: 'op-twice',
        tabId: 'tab-1',
        profile: { id: 'p', providerId: 'test-write' } as never,
        configRevision: 1,
        request: { providerId: 'test-write', kind: 'native' } as never,
        origin: 'user',
        owner: { kind: 'user' },
        policy: {},
        authorization: { kind: 'user' },
        executionOptions: { resultLimit: 10, timeoutMs: 30_000 },
        publication: 'query-result'
      } as never);
    } catch (error) {
      answer = `threw: ${(error as Error).message}`;
    }
    const row = operations.getAll().find((op) => op.id === 'op-twice');
    expect({ answer, row: row?.status }).toEqual({
      answer: expect.objectContaining({ status: 'success' }),
      row: 'completed'
    });
  });
});

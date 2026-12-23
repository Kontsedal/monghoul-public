import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import {
  createMongoQueryExecutor,
  mongoRunInput
} from '@sidecar/providers/mongodb/script/mongoQueryExecutor';
import { QueryRunCoordinator } from '@sidecar/providers/run/queryRunCoordinator';

/**
 * The protection refusal before a run registers.
 *
 * The source-text scan refuses destructive code on a protected connection before anything is
 * registered. That refusal is the whole answer: no operation, no history row, and no older run of
 * the tab stopped. An assistant that is refused has to be told, not disconnected; a user who is
 * refused sees the reason on the tab, unless another run of the tab owns it.
 *
 * The URI is unroutable. Every case returns BEFORE the pool is asked for a client, and the pool
 * here throws if it is asked, so a case that stopped short of the refusal fails loudly.
 */

const PROTECTED: ConnectionData = {
  id: 'c1',
  name: 'Production',
  uri: 'mongodb://198.51.100.1:27017',
  writeProtection: { enabled: true }
} as unknown as ConnectionData;

function makeCoordinator(hold?: Promise<void>) {
  const tabWrites: unknown[] = [];
  const registered: string[] = [];
  const stopped: string[] = [];
  const logRows: unknown[] = [];
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {
      setTabResult: async (...args: unknown[]) => {
        tabWrites.push(args);
        return true;
      },
      setTabExecuting: async (...args: unknown[]) => {
        tabWrites.push(args);
      }
    } as never,
    operationsModel: {
      register: (id: string) => registered.push(id),
      stop: (id: string) => {
        stopped.push(id);
        return true;
      },
      complete: () => {},
      markAsFailed: () => {},
      operations: new Map()
    } as never,
    operationLogs: {
      begin: (row: unknown) => {
        logRows.push(row);
        return { logId: 'log' };
      },
      finish: async () => true
    } as never
  });
  coordinator.register(
    createMongoQueryExecutor({
      connectionPool: {
        getOrCreate: async () => {
          // Only a run the test holds on purpose reaches a connect.
          if (!hold) throw new Error('the refusal must come before any connect');
          await hold;
          throw new Error('released');
        }
      } as never
    })
  );
  return { coordinator, tabWrites, registered, stopped, logRows };
}

function input(code: string, tabId?: string, operationId = 'op-1') {
  return mongoRunInput({
    operationId,
    ...(tabId === undefined ? {} : { tabId }),
    connection: PROTECTED,
    database: 'shop',
    text: code,
    owner: { kind: 'user' },
    authorization: { kind: 'user' },
    policy: { sandboxOrigin: 'mcp', logOrigin: 'mcp', bypassWriteProtection: false }
  });
}

describe('QueryRunCoordinator: the refusal before registration', () => {
  it('refuses destructive code on a protected connection and answers with the reason', async () => {
    const { coordinator, tabWrites, registered, logRows } = makeCoordinator();

    const outcome = await coordinator.run(input("db.collection('orders').deleteMany({})"));

    expect(outcome.state).toBe('rejected');
    expect(outcome.result.error).toContain('Write protection blocked');
    expect(outcome.result.error).toContain('deleteMany');
    expect(outcome.result.value).toBeUndefined();
    // The refusal is the answer: no tab, no operation, no history row.
    expect(tabWrites).toEqual([]);
    expect(registered).toEqual([]);
    expect(logRows).toEqual([]);
  });

  it('writes the same refusal to the tab when no run of the tab is in flight', async () => {
    const { coordinator, tabWrites } = makeCoordinator();

    const outcome = await coordinator.run(input("db.collection('orders').drop()", 't1'));

    // One payload both ways: the tab and the caller cannot disagree about what happened.
    // The run's own target goes with it.
    expect(tabWrites).toEqual([
      [
        't1',
        outcome.result,
        {
          operationId: 'op-1',
          target: expect.objectContaining({ connectionId: expect.any(String) })
        }
      ]
    ]);
    expect(outcome.result.error).toContain('Write protection blocked');
  });

  it('stops no older run of the tab and leaves the tab to it', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { coordinator, tabWrites, stopped, registered } = makeCoordinator(held);
    // An older run of the tab is in flight: it waits at its connect until the test releases it.
    const older = coordinator.run(input("db.collection('orders').find()", 't1', 'op-older'));
    while (!registered.includes('op-older')) await new Promise((r) => setTimeout(r, 0));
    const before = tabWrites.length;

    const refused = await coordinator.run(
      input("db.collection('orders').deleteMany({})", 't1', 'op-refused')
    );

    expect(refused.state).toBe('rejected');
    expect(stopped).toEqual([]);
    expect(registered).toEqual(['op-older']);
    // The tab belongs to the run in flight; the refusal did not write over its executing mark.
    expect(tabWrites.length).toBe(before);
    release();
    await older;
  });
});

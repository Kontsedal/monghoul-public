import { describe, expect, it } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { publishRun, type RunToPublish } from '@sidecar/providers/run/runPublisher';

/** Every step of publication that can throw, one at a time. The verdict survives each. */

type Run = RunToPublish<{ providerId: 'p'; kind: 'k' }, object, object>;

function setup(fail: 'tab-result' | 'log-row' | 'log-row-twice' | 'telemetry' | 'none') {
  const operations = new OperationsModel();
  operations.register('op', () => {}, { kind: 'query', title: 'Run', progressDescription: '' });
  const finished: unknown[] = [];
  const unsaved: unknown[][] = [];
  const logs = {
    finish: async (_id: string, row: unknown) => {
      if (fail === 'log-row-twice' || (fail === 'log-row' && finished.length === 0)) {
        finished.push('threw');
        throw new Error('log store down');
      }
      finished.push(row);
      return true;
    }
  };
  const run = (status: 'success' | 'unknown', keepsVerdict: boolean, activity?: object): Run => ({
    executor: {
      storesDocuments: () => false,
      logFinish: async (_input: unknown, outcome: { status: string }) => ({
        state: outcome.status,
        durationMs: 1
      }),
      track: () => {
        if (fail === 'telemetry') throw new Error('telemetry down');
      }
    } as never,
    input: { operationId: 'op', ...(activity ? { activity } : {}) } as never,
    verdict: {
      status,
      result: { ran: true },
      ...(status === 'unknown'
        ? { message: 'Operation cancelled. Some changes may be saved.' }
        : {})
    },
    tab: {
      tabId: 'tab',
      target: { connectionId: 'c', configRevision: 1 },
      results: {
        setExecuting: async () => {},
        setResult: async () => {
          if (fail === 'tab-result') throw new Error('result store down');
          return true;
        },
        setUnsaved: async (...args: unknown[]) => {
          unsaved.push(args);
        }
      }
    },
    keepsVerdict,
    failedOutcome: (error) => ({
      status: 'error',
      message: (error as Error).message,
      result: { failed: true }
    }),
    durationMs: 1,
    superseded: false,
    logId: 'log'
  });
  const publish = (status: 'success' | 'unknown', keepsVerdict = true, activity?: object) =>
    publishRun(
      { operationsModel: operations, operationLogs: logs },
      run(status, keepsVerdict, activity)
    );
  const row = () => operations.getAll().find((op) => op.id === 'op')?.status;
  return { publish, finished, row, unsaved };
}

describe('publication', () => {
  it('stores the tab result, the log row and the operation row', async () => {
    const { publish, finished, row } = setup('none');
    const { reported, publication } = await publish('success');
    expect({ status: reported.status, publication, row: row() }).toEqual({
      status: 'success',
      publication: { published: true },
      row: 'completed'
    });
    expect(finished).toEqual([{ state: 'success', durationMs: 1 }]);
  });

  for (const status of ['success', 'unknown'] as const) {
    it(`keeps a ${status} verdict when the tab result cannot be stored`, async () => {
      const { publish, finished } = setup('tab-result');
      const { reported, publication } = await publish(status);
      expect(reported.status).toBe(status);
      expect(publication).toEqual({
        published: false,
        failure: { step: 'tab-result', message: 'result store down' }
      });
      expect(finished).toEqual([{ state: status, durationMs: 1 }]);
    });
  }

  it('settles the operation row of an unknown verdict as unknown, not failed', async () => {
    const { publish, row } = setup('none');
    await publish('unknown');
    expect(row()).toBe('unknown');
  });

  it('ends the log row with no detail when its first write fails', async () => {
    const { publish, finished } = setup('log-row');
    const { reported } = await publish('unknown');
    expect(reported.status).toBe('unknown');
    expect(finished).toEqual(['threw', { state: 'unknown', durationMs: 1 }]);
  });

  it('settles the run when the log row cannot end at all, or telemetry throws', async () => {
    for (const fail of ['log-row-twice', 'telemetry'] as const) {
      const { publish, row } = setup(fail);
      const { reported } = await publish('success');
      expect({ fail, status: reported.status, row: row() }).toEqual({
        fail,
        status: 'success',
        row: 'completed'
      });
    }
  });

  it('ends the executing mark of a tab whose result was lost, with what the run did', async () => {
    const finishedRun = setup('tab-result');
    await finishedRun.publish('success');
    expect(finishedRun.unsaved).toEqual([
      ['tab', 'op', 'The run finished. Its result could not be saved: result store down.']
    ]);
    const unknownRun = setup('tab-result');
    await unknownRun.publish('unknown');
    expect(unknownRun.unsaved).toEqual([
      [
        'tab',
        'op',
        'Operation cancelled. Some changes may be saved. Its result could not be saved: result store down.'
      ]
    ]);
  });

  it('leaves the mark alone when the result was stored', async () => {
    const { publish, unsaved } = setup('none');
    await publish('success');
    expect(unsaved).toEqual([]);
  });

  it('reports a lost read as failed, from the failed outcome', async () => {
    const { publish, row } = setup('tab-result');
    const { reported } = await publish('success', false);
    expect(reported).toMatchObject({ status: 'error', message: 'result store down' });
    expect(row()).toBe('failed');
  });

  it('keeps an unknown verdict when its result was lost, though the run kept no verdict', async () => {
    // The run may have written: calling it failed would invite the user to run it again.
    const { publish, row } = setup('tab-result');
    const { reported } = await publish('unknown', false);
    expect(reported.status).toBe('unknown');
    expect(row()).toBe('unknown');
  });

  it("names a rename's new name in the log row only when the rename succeeded", async () => {
    const renamed = { renamedTo: { collection: 'after' } };
    const done = setup('none');
    await done.publish('success', true, renamed);
    expect(done.finished).toEqual([
      { state: 'success', durationMs: 1, renamedTo: { collection: 'after' } }
    ]);
    const unsure = setup('none');
    await unsure.publish('unknown', true, renamed);
    expect(unsure.finished).toEqual([{ state: 'unknown', durationMs: 1 }]);
  });
});

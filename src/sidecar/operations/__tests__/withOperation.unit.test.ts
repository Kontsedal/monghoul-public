import { afterEach, beforeEach, describe, expect, it, jest, mock } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { FAILURE_LINGER_MS, withOperation } from '@sidecar/operations/withOperation';
import { subscribe } from '@sidecar/platform/eventBus';
import { rejection } from '@tests/helpers/rejection';

/** Mirrors `LINGER_MS` in the model: how long a row settled BY the model lingers. */
const LINGER_MS = 5000;

describe('withOperation', () => {
  let model: OperationsModel;
  let events: any[];
  let unsub: () => void;

  const ofType = (type: string) => events.filter((e) => e.type === type);
  const toasts = () => ofType('toast:show');
  const row = (id: string) => model.getAll().find((op) => op.id === id);

  beforeEach(() => {
    // Fake timers make the linger-deletes deterministic — the helper schedules one of its own for
    // the failure path, which the model deliberately does not do.
    jest.useFakeTimers();
    model = new OperationsModel();
    events = [];
    unsub = subscribe((e) => events.push(e));
  });

  afterEach(() => {
    unsub();
    jest.useRealTimers();
  });

  it('registers a running, indeterminate, quiet row for the duration of the run', async () => {
    let seen: ReturnType<typeof row> | undefined;
    await withOperation(
      model,
      { id: 'op-1', kind: 'stats', title: 'Collection stats' },
      async () => {
        seen = row('op-1');
        return 'ok';
      }
    );

    expect(seen).toMatchObject({
      id: 'op-1',
      kind: 'stats',
      title: 'Collection stats',
      status: 'running',
      progress: null,
      cancellable: true
    });
    expect(ofType('operation:started')).toHaveLength(1);
  });

  it('mints an id when the caller has none', async () => {
    let observedId: string | undefined;
    await withOperation(model, { kind: 'sync', title: 'Sync' }, async () => {
      observedId = model.getAll()[0]?.id;
    });

    expect(observedId).toBeTruthy();
    expect(observedId).not.toBe('');
    expect(ofType('operation:started')[0].payload.operation.id).toBe(observedId);
  });

  it('passes the connection id and a custom description through', async () => {
    let seen: ReturnType<typeof row> | undefined;
    await withOperation(
      model,
      {
        id: 'op-1',
        kind: 'query',
        title: 'Update field',
        connectionId: 'conn-7',
        progressDescription: 'Writing…'
      },
      async () => {
        seen = row('op-1');
      }
    );

    expect(seen).toMatchObject({ connectionId: 'conn-7', progressDescription: 'Writing…' });
  });

  it('returns the run result and completes the row, which then lingers before removal', async () => {
    const result = await withOperation(
      model,
      { id: 'op-1', kind: 'stats', title: 'Collection stats' },
      async () => 42
    );

    expect(result).toBe(42);
    expect(ofType('operation:settled')[0].payload.operation.status).toBe('completed');
    expect(model.has('op-1')).toBe(true);

    jest.advanceTimersByTime(LINGER_MS);
    expect(model.has('op-1')).toBe(false);
    expect(ofType('operation:removed')).toHaveLength(1);
  });

  it('marks a failed run, rethrows the original error, and stays quiet by default', async () => {
    const boom = new Error('ping failed');

    const error = await rejection(
      withOperation(model, { id: 'op-1', kind: 'stats', title: 'Collection stats' }, async () => {
        throw boom;
      })
    );
    expect(error).toBe(boom);

    expect(row('op-1')).toMatchObject({
      status: 'failed',
      progressDescription: 'Failed: ping failed'
    });
    // The mutation the caller is awaiting already rejects with `boom` — no second report.
    expect(toasts()).toHaveLength(0);
  });

  it('toasts a failure when the caller opts out of quiet', async () => {
    const error = await rejection(
      withOperation(
        model,
        { id: 'op-1', kind: 'stats', title: 'Collection stats', quiet: false },
        async () => {
          throw new Error('ping failed');
        }
      )
    );
    expect(error.message).toContain('ping failed');

    expect(toasts()).toEqual([
      {
        type: 'toast:show',
        payload: { message: 'Collection stats failed: ping failed', level: 'error' }
      }
    ]);
  });

  it('stringifies a non-Error throw', async () => {
    const error = await rejection<string>(
      withOperation(model, { id: 'op-1', kind: 'sync', title: 'Sync' }, async () => {
        throw 'plain string';
      })
    );
    expect(error).toBe('plain string');

    expect(row('op-1')?.progressDescription).toBe('Failed: plain string');
  });

  it('removes a failed row after its own linger window — the model schedules none', async () => {
    await rejection(
      withOperation(model, { id: 'op-1', kind: 'sync', title: 'Sync' }, async () => {
        throw new Error('nope');
      })
    );

    jest.advanceTimersByTime(FAILURE_LINGER_MS - 1);
    expect(model.has('op-1')).toBe(true);

    jest.advanceTimersByTime(1);
    expect(model.has('op-1')).toBe(false);
    expect(ofType('operation:removed')).toEqual([
      { type: 'operation:removed', payload: { operationId: 'op-1' } }
    ]);
  });

  it('never lets a failed row timer delete a re-registered row on the same id', async () => {
    await rejection(
      withOperation(model, { id: 'op-1', kind: 'sync', title: 'Sync' }, async () => {
        throw new Error('nope');
      })
    );

    // Same id, second attempt — legal, and its row must survive the first attempt's timer.
    model.register(
      'op-1',
      mock(() => {}),
      { kind: 'sync', title: 'Sync' }
    );

    jest.advanceTimersByTime(FAILURE_LINGER_MS);
    expect(model.has('op-1')).toBe(true);
    expect(row('op-1')?.status).toBe('running');
  });

  it('aborts the signal handed to the run and rethrows the abort reason', async () => {
    let aborted = false;
    const promise = withOperation(
      model,
      { id: 'op-1', kind: 'testConnection', title: 'Test connection' },
      (signal) =>
        new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(signal.reason);
          });
        })
    );

    expect(model.stop('op-1')).toBe(true);

    const error = await rejection(promise);
    expect(error.message).toContain('Operation cancelled');
    expect(aborted).toBe(true);
    expect(row('op-1')).toMatchObject({
      status: 'cancelled',
      progressDescription: 'Cancelled by user'
    });
    // Cancel is the user's own doing, and `quiet` keeps the model from announcing it.
    expect(toasts()).toHaveLength(0);
  });

  it('does not re-settle a cancelled row when the run resolves anyway', async () => {
    let finish: (() => void) | undefined;
    const promise = withOperation(
      model,
      { id: 'op-1', kind: 'testConnection', title: 'Test connection' },
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );

    model.stop('op-1');
    finish?.();
    await promise;

    expect(row('op-1')?.status).toBe('cancelled');
    expect(ofType('operation:settled')).toHaveLength(1);
  });

  it('reports the abort reason even when the run rejects with something else', async () => {
    const promise = withOperation(
      model,
      { id: 'op-1', kind: 'stats', title: 'Collection stats' },
      (signal) =>
        new Promise<void>((_, reject) => {
          // A driver whose own error surfaces first — the user still asked for a cancel.
          signal.addEventListener('abort', () => reject(new Error('MongoNotConnectedError')));
        })
    );

    model.stop('op-1');

    const error = await rejection(promise);
    expect(error.message).toContain('Operation cancelled');
    expect(row('op-1')?.status).toBe('cancelled');
  });
});

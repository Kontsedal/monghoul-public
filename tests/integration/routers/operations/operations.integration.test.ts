import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { subscribe } from '@sidecar/platform/eventBus';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

describe('operations router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('operations');
  });

  afterEach(() => app.cleanup());

  describe('listOperations', () => {
    it('returns empty array initially', async () => {
      const result = await app.caller.operations.listOperations();
      expect(result).toEqual([]);
    });

    it('returns every registered operation, whatever its kind', async () => {
      // The `longTask` gate is gone: a query execution is as visible as an export.
      app.operationsModel.register('op-export', () => {}, {
        kind: 'export',
        title: 'Exporting data',
        determinate: true
      });
      app.operationsModel.register('op-query', () => {}, {
        kind: 'query',
        title: 'Query on shop',
        connectionId: 'conn-1',
        quiet: true
      });

      const result = await app.caller.operations.listOperations();
      expect(result.map((op) => op.id).sort()).toEqual(['op-export', 'op-query']);
      expect(result.find((op) => op.id === 'op-query')).toMatchObject({
        kind: 'query',
        status: 'running',
        title: 'Query on shop',
        connectionId: 'conn-1',
        // Indeterminate: a spinner, not a 0% bar.
        progress: null,
        cancellable: true
      });
    });

    it('reflects progress updates', async () => {
      app.operationsModel.register('op-prog', () => {}, {
        kind: 'export',
        title: 'Progress Test',
        progressDescription: 'Starting...',
        determinate: true
      });

      app.operationsModel.updateProgress('op-prog', 75, '75% done');

      const result = await app.caller.operations.listOperations();
      expect(result[0]!.progress).toBe(75);
      expect(result[0]!.progressDescription).toBe('75% done');
    });

    it('auto-completes at 100%', async () => {
      app.operationsModel.register('op-complete', () => {}, {
        kind: 'export',
        title: 'Complete Test',
        determinate: true
      });

      app.operationsModel.updateProgress('op-complete', 100, 'Done!');

      const result = await app.caller.operations.listOperations();
      expect(result[0]!.status).toBe('completed');
    });

    it('settles an indeterminate operation through complete()', async () => {
      app.operationsModel.register('op-stats', () => {}, {
        kind: 'stats',
        title: 'Calculating stats: shop.orders'
      });

      app.operationsModel.complete('op-stats');

      const result = await app.caller.operations.listOperations();
      expect(result[0]).toMatchObject({ status: 'completed', progress: null });
    });
  });

  describe('cancelTask', () => {
    it('cancels an existing task', async () => {
      const stopFn = mock(() => {});
      app.operationsModel.register('op-cancel', stopFn, {
        kind: 'export',
        title: 'Cancel Me',
        determinate: true
      });

      const result = await app.caller.operations.cancelTask({
        operationId: 'op-cancel'
      });
      expect(result.stopped).toBe(true);
      expect(stopFn).toHaveBeenCalled();
    });

    it('returns stopped: false for non-existent operation', async () => {
      const result = await app.caller.operations.cancelTask({
        operationId: 'non-existent'
      });
      expect(result.stopped).toBe(false);
    });

    it('marks operation as cancelled after cancellation', async () => {
      app.operationsModel.register('op-remove', () => {}, {
        kind: 'export',
        title: 'Remove Test',
        determinate: true
      });

      await app.caller.operations.cancelTask({ operationId: 'op-remove' });

      const result = await app.caller.operations.listOperations();
      expect(result.length).toBe(1);
      expect(result[0]!.status).toBe('cancelled');
    });

    it('cancels a quiet request-path operation without toasting about it', async () => {
      // A query/stats/connect row is awaited by a mutation that already reports the error; a
      // "… cancelled" toast on top of it double-reports. The lifecycle event still fires.
      const events: any[] = [];
      const unsub = subscribe((e) => events.push(e));
      const stopFn = mock(() => {});
      app.operationsModel.register('op-quiet', stopFn, {
        kind: 'query',
        title: 'Query on shop',
        quiet: true
      });
      events.length = 0;

      const result = await app.caller.operations.cancelTask({ operationId: 'op-quiet' });
      unsub();

      expect(result.stopped).toBe(true);
      expect(stopFn).toHaveBeenCalled();
      expect(events.filter((e) => e.type === 'toast:show')).toEqual([]);
      expect(events.filter((e) => e.type === 'operation:settled')).toHaveLength(1);
      expect((await app.caller.operations.listOperations())[0]!.status).toBe('cancelled');
    });
  });
});

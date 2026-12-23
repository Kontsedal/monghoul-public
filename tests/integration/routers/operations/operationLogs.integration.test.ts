import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { newLogId } from '@sidecar/operations/activity/logId';
import * as schema from '@sidecar/platform/storage/schema';
import { activityRows } from '@tests/helpers/app/activityRows';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { nanoid } from 'nanoid';

describe('operationLogs router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('operation-logs');
  });

  afterEach(() => app.cleanup());

  function insertLog(overrides: Partial<schema.NewOperationLog> = {}) {
    const now = new Date();
    const id = overrides.id || nanoid();
    app.db
      .insert(schema.operationLogs)
      .values({
        id,
        operationType: 'query',
        durationMs: 100,
        status: 'success',
        createdAt: now,
        ...overrides
      })
      .run();
    return id;
  }

  describe('the removed legacy routes', () => {
    it('registers no list, count, distinctCollections or getById, and the seven activity routes', () => {
      const keys = Object.keys(app.router._def.procedures);
      for (const name of ['list', 'count', 'distinctCollections', 'getById']) {
        expect(keys).not.toContain(`operationLogs.${name}`);
      }
      for (const name of [
        'listActivities',
        'countActivities',
        'activityFacets',
        'getActivity',
        'listActivitySteps',
        'describeClearActivities',
        'clearActivities'
      ]) {
        expect(keys).toContain(`operationLogs.${name}`);
      }
    });
  });

  describe('the list order', () => {
    it('lists a burst inside one second newest first, and keeps every row', async () => {
      // `created_at` is whole seconds, so these 251 rows tie on it. The list breaks the tie by
      // the log ID, and a new ID rises as the rows are written. So the newest row is
      // first. 251 rows also span more than one page of the list.
      const second = new Date('2026-10-02T10:00:00Z');
      const ids = Array.from({ length: 251 }, (_, i) => newLogId(second.getTime() + i));
      for (const id of ids) insertLog({ id, createdAt: second });

      const result = await activityRows(app.caller.operationLogs);
      expect(result.map((row) => row.logId)).toEqual([...ids].reverse());
    });
  });

  describe('delete', () => {
    it('deletes a log entry', async () => {
      const id = insertLog();

      const result = await app.caller.operationLogs.delete(id);
      expect(result.success).toBe(true);

      expect(await activityRows(app.caller.operationLogs)).toEqual([]);
    });
  });

  describe('clear', () => {
    it('clears all log entries', async () => {
      insertLog();
      insertLog();
      insertLog();

      const result = await app.caller.operationLogs.clear();
      expect(result.success).toBe(true);

      expect(await activityRows(app.caller.operationLogs)).toEqual([]);
    });

    it('works when already empty', async () => {
      const result = await app.caller.operationLogs.clear();
      expect(result.success).toBe(true);
    });
  });
});

import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ActivityFilter } from '@shared/activity';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { activityRows } from '@tests/helpers/app/activityRows';
import { logThroughOwner } from '@tests/helpers/app/logRows';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * `operation_logs.origin` — who caused the operation.
 *
 * The column was added in 1.9.2 with no DEFAULT and no backfill, so every row a real user
 * already has is NULL. Two rules follow, and both are asserted here because getting either wrong
 * looks like data loss to the person reading the Logs modal: NULL reads as `'user'` on the way
 * out, and the "User" filter matches those NULL rows rather than an empty table.
 */

const { db, sqlite, path } = createTestDatabase('operation-logs-origin');
const repository = new OperationLogsRepository(db);
const model = new OperationLogsModel(repository, new UIStateModel(new UIStateRepository(db)));

/** A row through the log owner, the one writer, with the origin given. */
const logAs = (origin: 'user' | 'mcp') => logThroughOwner(model.owner, sqlite, { origin });

/** The count of the rows that match the filter, in every mode. */
const count = (filter: ActivityFilter) =>
  model.countActivities({ filter: { mode: 'all', ...filter }, window: undefined });

beforeEach(() => {
  sqlite.exec('DELETE FROM operation_logs');
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('operation log origin', () => {
  it('persists an origin the caller names', async () => {
    const log = await logAs('mcp');

    expect(model.getActivity(log.id, undefined)?.activity.origin).toBe('mcp');
  });

  it("reads a pre-1.9.2 NULL as 'user' rather than handing the renderer a null", async () => {
    sqlite.exec(
      `INSERT INTO operation_logs (id, operation_type, duration_ms, status, origin, created_at)
       VALUES ('legacy', 'query', 5, 'success', NULL, 1000)`
    );

    expect(model.getActivity('legacy', undefined)?.activity.origin).toBe('user');
    expect((await activityRows(model))[0]?.origin).toBe('user');
  });

  describe('the source filter', () => {
    beforeEach(async () => {
      sqlite.exec(
        `INSERT INTO operation_logs (id, operation_type, duration_ms, status, origin, created_at)
         VALUES ('legacy', 'query', 5, 'success', NULL, 1000)`
      );
      await logAs('user');
      await logAs('mcp');
    });

    it("matches NULL rows as well as tagged ones under 'user'", async () => {
      const logs = await activityRows(model, { origins: ['user'] });

      expect(logs).toHaveLength(2);
      expect(logs.some((log) => log.logId === 'legacy')).toBe(true);
      expect(count({ origins: ['user'] })).toBe(2);
    });

    it("matches only tagged rows under 'mcp'", async () => {
      const logs = await activityRows(model, { origins: ['mcp'] });

      expect(logs).toHaveLength(1);
      expect(logs[0]?.origin).toBe('mcp');
      expect(count({ origins: ['mcp'] })).toBe(1);
    });

    it('leaves every row visible when no source is named', async () => {
      expect(count({})).toBe(3);
    });
  });
});

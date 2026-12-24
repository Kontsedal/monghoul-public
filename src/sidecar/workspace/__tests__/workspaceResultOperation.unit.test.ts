import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { QueryResult, SerializedMongoValue } from '@shared/types';
import { forgetSessionResult, rememberSessionResult } from '@sidecar/workspace/tabs/sessionResults';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * A tab result names the operation that wrote it, so `result_get` can find an operation's stored
 * result, and tell it from the tab's later one.
 */

describe('WorkspaceModel and the operation of a tab result', () => {
  let dbPath: string;
  let model: WorkspaceModel;
  let sqlite: ReturnType<typeof createTestDatabase>['sqlite'];

  beforeEach(() => {
    const ctx = createTestDatabase('result-operation');
    dbPath = ctx.path;
    sqlite = ctx.sqlite;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));
    const now = Date.now();
    ctx.sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, NULL, ${now}, ${now});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, created_at, updated_at)
      VALUES
        ('t1', 'query', 'One', 0, 'p1', '{"connectionId":"c1","dbName":"shop","code":"db.x.find()"}', ${now}, ${now}),
        ('t2', 'query', 'Two', 1, 'p1', '{"connectionId":"c2","dbName":"crm","code":"db.y.find()"}', ${now}, ${now});
    `);
  });

  afterEach(() => {
    forgetSessionResult('t1');
    forgetSessionResult('t2');
    cleanupTestDatabase(dbPath);
  });

  const TARGET = { connectionId: 'c1', database: 'shop', configRevision: 1 };
  const docs = (n: number) => [{ _id: n }] as unknown as SerializedMongoValue;
  const result = (n: number): QueryResult => ({ value: docs(n), executedAt: 'x' });

  it('stamps the operation on the result, and the run in flight while it runs', async () => {
    await model.setTabResult('t1', result(1), { operationId: 'op-1', target: TARGET });
    expect(await model.latestOperationId('t1')).toBe('op-1');

    await model.setTabExecuting('t1', 'op-2');
    expect(await model.latestOperationId('t1')).toBe('op-2');
    // While the next run runs, the stored documents are still op-1's, and say so.
    expect((await model.findResultOfOperation('op-1'))?.stored.value).toEqual(docs(1));

    await model.setTabResult('t1', result(2), { operationId: 'op-2', target: TARGET });
    expect(await model.latestOperationId('t1')).toBe('op-2');
  });

  it('finds an operation only while its tab still holds its result', async () => {
    await model.setTabResult('t1', result(1), { operationId: 'op-1', target: TARGET });
    expect(await model.findResultOfOperation('op-1')).toMatchObject({
      tabId: 't1',
      connectionId: 'c1',
      database: 'shop',
      stored: { value: docs(1), operationId: 'op-1' }
    });

    await model.setTabResult('t1', result(2), { operationId: 'op-2', target: TARGET });
    expect(await model.findResultOfOperation('op-1')).toBeUndefined();
    expect(await model.findResultOfOperation('op-unknown')).toBeUndefined();
  });

  it('finds nothing for a closed tab', async () => {
    await model.setTabResult('t2', result(1), { operationId: 'op-9', target: TARGET });
    sqlite.exec(`UPDATE tabs SET closed_at = ${Date.now()} WHERE id = 't2'`);
    expect(await model.findResultOfOperation('op-9')).toBeUndefined();
  });

  it('keeps the documents off disk for an off connection, marks the row, and holds the session copy', async () => {
    await model.setTabResult('t1', result(1), {
      operationId: 'op-1',
      target: TARGET,
      storeDocuments: false
    });

    const held = await model.findResultOfOperation('op-1');
    expect(held?.stored.value).toBeUndefined();
    expect(held?.stored.documentsWithheld).toBe(true);
    expect(held?.stored.operationId).toBe('op-1');
    expect(held?.session).toMatchObject({ value: docs(1), operationId: 'op-1' });

    forgetSessionResult('t1');
    expect((await model.findResultOfOperation('op-1'))?.session).toBeUndefined();
  });

  it('answers no latest operation for a tab with no result, or one written before 2.0', async () => {
    expect(await model.latestOperationId('t2')).toBeUndefined();
    await model.setTabResult('t2', result(1));
    expect(await model.latestOperationId('t2')).toBeUndefined();
  });

  it('answers nothing when the row it found holds another operation by now', async () => {
    await model.setTabResult('t1', result(2), { operationId: 'op-2', target: TARGET });
    // The lookup and the read are two steps; a run that lands between them replaces the row.
    const repository = (model as unknown as { repository: WorkspaceRepository }).repository;
    repository.findTabIdByResultOperation = async () => 't1';
    expect(await model.findResultOfOperation('op-1')).toBeUndefined();
  });

  it('takes no session copy of another operation', async () => {
    await model.setTabResult('t1', result(1), {
      operationId: 'op-1',
      target: TARGET,
      storeDocuments: false
    });
    rememberSessionResult('t1', { value: docs(9), operationId: 'op-9' });
    expect((await model.findResultOfOperation('op-1'))?.session).toBeUndefined();
  });

  it('keeps the run’s own target when the tab switches to another connection', async () => {
    await model.setTabResult('t1', result(1), { operationId: 'op-1', target: TARGET });
    await model.updateTabTarget('t1', 'c2', 'crm');
    expect(await model.findResultOfOperation('op-1')).toMatchObject({
      connectionId: 'c1',
      database: 'shop',
      configRevision: 1
    });
  });

  it('finds no result whose run wrote no target, rather than guess from the tab', async () => {
    await model.setTabResult('t1', result(1), { operationId: 'op-1' });
    expect(await model.findResultOfOperation('op-1')).toBeUndefined();
  });

  it('gives a clone no operation of its own', async () => {
    await model.setTabResult('t1', result(1), { operationId: 'op-1', target: TARGET });
    const clone = await model.cloneTab('t1');
    const copied = (clone as { result?: QueryResult }).result;
    expect(copied?.value).toEqual(docs(1));
    expect(copied?.operationId).toBeUndefined();
    expect(copied?.runTarget).toBeUndefined();
    expect((await model.findResultOfOperation('op-1'))?.tabId).toBe('t1');
  });

  it('drops the interrupted run from the row at startup', async () => {
    await model.setTabResult('t1', result(1), { operationId: 'op-1', target: TARGET });
    await model.setTabExecuting('t1', 'op-2');
    await model.clearStaleExecutingFlags();
    expect(await model.latestOperationId('t1')).toBe('op-1');
    const row = sqlite.query("SELECT result FROM tab_results WHERE tab_id = 't1'").get() as {
      result: string;
    };
    expect(JSON.parse(row.result).executingOperationId).toBeUndefined();
  });

  it('shows no reader the withheld mark', async () => {
    await model.setTabResult('t1', result(1), {
      operationId: 'op-1',
      target: TARGET,
      storeDocuments: false
    });
    forgetSessionResult('t1');
    const tab = (await model.getTab('t1')) as { result?: Record<string, unknown> };
    expect(tab.result && 'documentsWithheld' in tab.result).toBe(false);
  });

  it('a tab close drops the tab’s kept results', async () => {
    const forgotten: string[] = [];
    model.bindResults({ forgetTab: (tabId) => forgotten.push(tabId) });
    await model.removeTab('t2');
    expect(forgotten).toEqual(['t2']);
  });

  it('ends the executing mark of a run whose result was lost, and shows what it did', async () => {
    await model.setTabResult('t1', result(1), { operationId: 'op-1', target: TARGET });
    await model.setTabExecuting('t1', 'op-2');
    expect((await model.getQueryTab('t1'))?.result?.executing).toBe(true);

    await model.setTabUnsaved(
      't1',
      'op-2',
      'The run finished. Its result could not be saved: full.'
    );
    const tab = await model.getQueryTab('t1');
    expect(tab?.result).toMatchObject({
      executing: false,
      error: 'The run finished. Its result could not be saved: full.',
      operationId: 'op-2'
    });
    // The documents of the run before are not shown as this run's.
    expect(tab?.result?.value).toBeUndefined();
  });
});

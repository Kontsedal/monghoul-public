import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { type broadcastEvent, subscribe } from '@sidecar/platform/eventBus';
import { createWriteReceipts } from '@sidecar/providers/writes/providerWriteReceiptsModel';
import {
  forgetProviderResult,
  withProviderSession
} from '@sidecar/workspace/tabs/providerSessionResults';
import {
  INTERRUPTED_SCRIPT_TEXT,
  INTERRUPTED_TEXT,
  ProviderTabRuns
} from '@sidecar/workspace/tabs/providerTabRuns';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * A provider tab's run state: the executing mark in `tabs.data`, the envelope in `tab_results`, the
 * tab events, and the rows a profile keeps off disk. No case needs a PostgreSQL server;
 * `postgresqlRunsRoute.integration.test.ts` runs the whole route over the fixture.
 */

let app: TestApp;
let runs: ProviderTabRuns;
beforeEach(async () => {
  app = await createTestApp(`provider-runs-${Math.random().toString(36).slice(2, 8)}`);
  runs = new ProviderTabRuns(app.workspaceRepo, (tabId) => app.caller.tab.get({ id: tabId }));
});
afterEach(() => app.cleanup());

async function draft(): Promise<ProviderQueryTab> {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: 1,
    database: 'shop',
    username: 'reader',
    tls: { mode: 'disable' },
    connectTimeoutMs: 5000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `runs-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
    }
  });
  return app.caller.providerTabs.create({
    connectionId: id,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: 'shop',
      schema: null,
      text: 'SELECT 1',
      parameters: []
    }
  });
}

function result(operationId: string): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId,
    requestDigest: 'd'.repeat(64),
    status: 'success',
    executedAt: '2026-10-21T00:00:00.000Z',
    executionTimeMs: 3,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    command: 'SELECT',
    payload: {
      kind: 'tabular',
      columns: [
        {
          id: 'c0',
          ordinal: 0,
          name: 'n',
          typeOid: 23,
          typeName: 'int4',
          category: 'integer',
          format: 'postgres-text'
        }
      ],
      rows: [['1']],
      completeness: {
        reason: 'complete',
        rowsComplete: true,
        valuesComplete: true,
        continuation: null,
        rerunRequired: false
      }
    },
    notices: [{ severity: 'NOTICE', message: 'hello' }]
  };
}

const dataOf = (tabId: string): Record<string, unknown> =>
  JSON.parse(
    (app.sqlite.query('SELECT data FROM tabs WHERE id = ?').get(tabId) as { data: string }).data
  );

const storedResultOf = (tabId: string): Record<string, unknown> | undefined => {
  const row = app.sqlite.query('SELECT result FROM tab_results WHERE tab_id = ?').get(tabId) as {
    result: string;
  } | null;
  return row ? JSON.parse(row.result) : undefined;
};

async function providerTab(tabId: string): Promise<ProviderQueryTab> {
  const tab = await app.caller.tab.get({ id: tabId });
  if (tab?.type !== 'provider-query') throw new Error(`not a provider tab: ${tab?.type}`);
  return tab;
}

type Event = Parameters<typeof broadcastEvent>[0];

function watch() {
  const seen: Event[] = [];
  const stop = subscribe((event) => {
    seen.push(event);
  });
  return { seen, stop };
}

describe('the executing mark and the result', () => {
  it('the mark is data.execution, the result clears it, and both send the tab', async () => {
    const tab = await draft();
    const events = watch();
    await runs.setExecuting(tab.id, 'op-1');
    expect(dataOf(tab.id)['execution']).toMatchObject({ operationId: 'op-1' });
    expect((await providerTab(tab.id)).execution?.operationId).toBe('op-1');
    expect(await runs.setResult(tab.id, result('op-1'), { operationId: 'op-1' })).toBe(true);
    events.stop();
    expect(dataOf(tab.id)).not.toHaveProperty('execution');
    expect(storedResultOf(tab.id)).toEqual(result('op-1') as never);
    const stored = await providerTab(tab.id);
    expect(stored.result).toEqual(result('op-1'));
    expect(stored.execution).toBeUndefined();
    // The other keys of `data` stay (the request, its revision, the view).
    expect(dataOf(tab.id)).toMatchObject({ version: 1, requestRevision: 1, resultLimit: 1000 });
    const types = events.seen.map((event) => event.type);
    expect(types).toEqual(expect.arrayContaining(['tab:execute-start', 'tab:execute-complete']));
    const start = events.seen.find((event) => event.type === 'tab:execute-start');
    expect(((start?.payload ?? {}) as { operationId?: string }).operationId).toBe('op-1');
  });

  it("a result of another run leaves the newer run's mark", async () => {
    const tab = await draft();
    await runs.setExecuting(tab.id, 'op-new');
    expect(await runs.setResult(tab.id, result('op-old'), { operationId: 'op-old' })).toBe(true);
    expect(dataOf(tab.id)['execution']).toMatchObject({ operationId: 'op-new' });
  });

  it('with the rows kept off disk, the disk is marked and has no rows or notices; the event has them', async () => {
    const tab = await draft();
    const events = watch();
    await runs.setResult(tab.id, result('op-2'), { operationId: 'op-2', storeDocuments: false });
    events.stop();
    const disk = storedResultOf(tab.id);
    expect(disk).not.toHaveProperty('notices');
    expect(disk).toMatchObject({
      operationId: 'op-2',
      status: 'success',
      rowsWithheld: true,
      payload: { rows: [], columns: [{ name: 'n' }], completeness: { reason: 'complete' } }
    });
    // This session reads the whole result...
    expect((await providerTab(tab.id)).result).toEqual(result('op-2'));
    // ...and after a restart, which empties the session, the stored copy: marked, not empty.
    forgetProviderResult(tab.id);
    const restored = await providerTab(tab.id);
    expect(restored.result).toMatchObject({ status: 'success', rowsWithheld: true });
    const done = events.seen.find((event) => event.type === 'tab:execute-complete');
    expect(((done?.payload ?? {}) as { tab?: ProviderQueryTab }).tab?.result).toEqual(
      result('op-2')
    );
  });

  it("an error's detail, hint and constraint never reach the disk; with data off, nor its message", async () => {
    const failed = (operationId: string): SqlResult => {
      const { payload: _payload, notices: _notices, ...base } = result(operationId);
      return {
        ...base,
        status: 'error',
        error: {
          code: 'DATABASE_ERROR',
          message: 'duplicate key value violates unique constraint "u" (email)=(ann@example.com)',
          retryable: false,
          sqlState: '23505',
          position: 4,
          detail: 'Key (email)=(ann@example.com) already exists.',
          hint: 'a hint',
          constraint: 'u'
        }
      };
    };
    const kept = await draft();
    await runs.setResult(kept.id, failed('op-5'), { operationId: 'op-5' });
    expect(storedResultOf(kept.id)?.['error']).toEqual({
      code: 'DATABASE_ERROR',
      message: 'duplicate key value violates unique constraint "u" (email)=(ann@example.com)',
      retryable: false,
      sqlState: '23505',
      position: 4
    });
    const off = await draft();
    await runs.setResult(off.id, failed('op-6'), { operationId: 'op-6', storeDocuments: false });
    expect(storedResultOf(off.id)?.['error']).toEqual({
      code: 'DATABASE_ERROR',
      message: 'The query failed (DATABASE_ERROR).',
      retryable: false,
      sqlState: '23505',
      position: 4
    });
    forgetProviderResult(off.id);
    expect((await providerTab(off.id)).result).toMatchObject({
      status: 'error',
      rowsWithheld: true
    });
  });

  it('a closed tab, a missing tab and a tab of another kind take no write', async () => {
    const tab = await draft();
    await app.caller.tab.remove({ id: tab.id });
    expect(await runs.setResult(tab.id, result('op-3'), { operationId: 'op-3' })).toBe(false);
    await runs.setExecuting(tab.id, 'op-3');
    expect(storedResultOf(tab.id)).toBeUndefined();
    expect(await runs.setResult('no-such-tab', result('op-3'), { operationId: 'op-3' })).toBe(
      false
    );
    const other = await app.caller.tab.addMarkdown({ content: '# notes', title: 'notes' });
    expect(await runs.setResult(other.id, result('op-3'), { operationId: 'op-3' })).toBe(false);
    expect(storedResultOf(other.id)).toBeUndefined();
  });

  it('a mark that does not match its shape falls back, and the tab still reads', async () => {
    const tab = await draft();
    app.sqlite
      .query('UPDATE tabs SET data = json_set(data, ?, json(?)) WHERE id = ?')
      .run('$.execution', '{"operationId":7}', tab.id);
    const read = await providerTab(tab.id);
    expect(read.unavailable).toBeUndefined();
    expect(read.execution).toBeUndefined();
  });

  it("the session's rows go only over a withheld copy of the same run", async () => {
    const tab = await draft();
    await runs.setResult(tab.id, result('op-held'), {
      operationId: 'op-held',
      storeDocuments: false
    });
    const other = { ...result('op-other'), notices: undefined, rowsWithheld: true };
    other.payload = { ...tabularOf(result('op-other'))!, rows: [] };
    app.sqlite
      .query('UPDATE tab_results SET result = ? WHERE tab_id = ?')
      .run(JSON.stringify(other), tab.id);
    expect((await providerTab(tab.id)).result).toMatchObject({
      operationId: 'op-other',
      rowsWithheld: true,
      payload: { rows: [] }
    });
  });

  it('a run that stores normally, and a close, drop what the session held', async () => {
    const tab = await draft();
    await runs.setResult(tab.id, result('op-7'), { operationId: 'op-7', storeDocuments: false });
    expect((await providerTab(tab.id)).result).toEqual(result('op-7'));
    await runs.setResult(tab.id, result('op-8'), { operationId: 'op-8' });
    // A later withheld copy of another run does not take the dropped rows.
    app.sqlite.query('UPDATE tab_results SET result = ? WHERE tab_id = ?').run(
      JSON.stringify({
        ...result('op-7'),
        payload: { ...result('op-7').payload, rows: [] },
        notices: undefined,
        rowsWithheld: true
      }),
      tab.id
    );
    expect((await providerTab(tab.id)).result).toMatchObject({ rowsWithheld: true });
    const other = await draft();
    await runs.setResult(other.id, result('op-9'), { operationId: 'op-9', storeDocuments: false });
    await app.caller.tab.remove({ id: other.id });
    await app.caller.tab.restoreTab({ tabId: other.id });
    expect((await providerTab(other.id)).result).toBeUndefined();
  });

  it('the startup sweep clears every mark and leaves an open tab an interrupted read', async () => {
    const open = await draft();
    await runs.setExecuting(open.id, 'op-dead');
    const closed = await draft();
    await runs.setExecuting(closed.id, 'op-closed');
    await app.caller.tab.remove({ id: closed.id });
    // The mark survives a close only when a crash left it: put it back as a crash would.
    app.sqlite
      .query('UPDATE tabs SET data = json_set(data, ?, json(?)) WHERE id = ?')
      .run(
        '$.execution',
        '{"operationId":"op-closed","startedAt":"2026-10-21T00:00:00.000Z"}',
        closed.id
      );
    const finished = await draft();
    await runs.setResult(finished.id, result('op-done'), { operationId: 'op-done' });
    app.sqlite
      .query('UPDATE tabs SET data = json_set(data, ?, json(?)) WHERE id = ?')
      .run(
        '$.execution',
        '{"operationId":"op-done","startedAt":"2026-10-21T00:00:00.000Z"}',
        finished.id
      );

    expect(await app.mcpModels.workspaceModel.clearStaleExecutingFlags()).toBe(3);
    for (const id of [open.id, closed.id, finished.id]) {
      expect(dataOf(id)).not.toHaveProperty('execution');
    }
    expect((await providerTab(open.id)).result).toMatchObject({
      operationId: 'op-dead',
      status: 'error',
      requestRevision: 1,
      error: { code: 'QUERY_INTERRUPTED', message: INTERRUPTED_TEXT }
    });
    // A closed tab takes no result; a tab whose run finished keeps its result.
    expect(storedResultOf(closed.id)).toBeUndefined();
    expect((await providerTab(finished.id)).result).toEqual(result('op-done'));
    // A second sweep finds nothing.
    expect(await app.mcpModels.workspaceModel.clearStaleExecutingFlags()).toBe(0);
  });

  it('a script that writes comes back as an unknown outcome with no run again; a read script as interrupted', async () => {
    const writes = await draft();
    await runs.setExecuting(writes.id, 'op-script-w', { script: 'write' });
    expect(dataOf(writes.id)['execution']).toMatchObject({
      operationId: 'op-script-w',
      script: 'write'
    });
    expect((await providerTab(writes.id)).execution).toMatchObject({ script: 'write' });
    const reads = await draft();
    await runs.setExecuting(reads.id, 'op-script-r', { script: 'read' });
    expect(await app.mcpModels.workspaceModel.clearStaleExecutingFlags()).toBe(2);
    expect((await providerTab(writes.id)).result).toMatchObject({
      operationId: 'op-script-w',
      status: 'error',
      error: { code: 'SCRIPT_WRITE_UNKNOWN', message: INTERRUPTED_SCRIPT_TEXT, retryable: false }
    });
    expect((await providerTab(reads.id)).result).toMatchObject({
      operationId: 'op-script-r',
      error: { code: 'QUERY_INTERRUPTED', message: INTERRUPTED_TEXT }
    });
  });

  it("a lost write's tab gets the result its receipt holds, and the receipt settles", async () => {
    const receipts = createWriteReceipts(app.db);
    runs.bindWriteReceipts(receipts);
    const register = (operationId: string, connectionId: string) =>
      receipts.register({
        operationId,
        connectionId,
        providerId: 'postgresql',
        requestDigest: `digest-${operationId}`,
        submittedDigest: `digest-${operationId}`,
        modifiedByUser: false,
        requesterId: 'user',
        targetConnectionId: connectionId,
        configRevision: 1,
        targetDatabase: 'shop',
        sourceTabId: null,
        origin: 'user'
      });
    const tabs = { committed: await draft(), registered: await draft(), pending: await draft() };
    register('op-c', tabs.committed.connectionId);
    receipts.markExecuting('op-c');
    receipts.markCommitPending('op-c');
    receipts.settle('op-c', 'committed', { command: 'UPDATE', affectedRows: '3' });
    register('op-reg', tabs.registered.connectionId);
    register('op-cp', tabs.pending.connectionId);
    receipts.markExecuting('op-cp');
    receipts.markCommitPending('op-cp');
    await runs.setExecuting(tabs.committed.id, 'op-c');
    await runs.setExecuting(tabs.registered.id, 'op-reg');
    await runs.setExecuting(tabs.pending.id, 'op-cp');

    expect(await runs.sweep()).toBe(3);
    // Nothing says "Run it again": the receipt's outcome stands.
    expect((await providerTab(tabs.committed.id)).result).toMatchObject({
      operationId: 'op-c',
      requestDigest: 'digest-op-c',
      status: 'success',
      writeOutcome: 'committed',
      payload: { kind: 'command', command: 'UPDATE', affectedRows: '3' }
    });
    expect((await providerTab(tabs.registered.id)).result).toMatchObject({
      status: 'error',
      writeOutcome: 'not-dispatched',
      error: { code: 'WRITE_NOT_SENT', retryable: false }
    });
    expect((await providerTab(tabs.pending.id)).result).toMatchObject({
      status: 'unknown',
      writeOutcome: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN', retryable: false }
    });
    // The unfinished receipts settled once, by the recovery table.
    expect(receipts.get('op-reg')?.phase).toBe('not-dispatched');
    expect(receipts.get('op-cp')?.phase).toBe('unknown');
    expect(receipts.unfinished()).toEqual([]);
  });

  it('a receipt left at executing reads as unknown, never rolled back', () => {
    const receipts = createWriteReceipts(app.db);
    receipts.register({
      operationId: 'op-ex',
      connectionId: null,
      providerId: 'postgresql',
      requestDigest: 'd',
      submittedDigest: 'd',
      modifiedByUser: false,
      requesterId: 'user',
      targetConnectionId: 'gone',
      configRevision: 1,
      targetDatabase: 'shop',
      sourceTabId: null,
      origin: 'user'
    });
    receipts.markExecuting('op-ex');
    expect(receipts.recoverAfterRestart().map((r) => [r.operationId, r.phase])).toEqual([
      ['op-ex', 'unknown']
    ]);
    expect(receipts.recoverAfterRestart()).toEqual([]);
  });

  it('a mark over the result of an older run leaves an interrupted read, not the old rows', async () => {
    const tab = await draft();
    await runs.setResult(tab.id, result('op-older'), { operationId: 'op-older' });
    await runs.setExecuting(tab.id, 'op-newer');
    const started = (dataOf(tab.id)['execution'] as { startedAt: string }).startedAt;
    // The source is saved during the run: the run read revision 1, the tab is at 2 now.
    await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: { ...tab.request, text: 'SELECT 2' }
    });
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { resultLimit: 250 } });
    await app.mcpModels.workspaceModel.clearStaleExecutingFlags();
    const after = await providerTab(tab.id);
    expect(after.result).toMatchObject({
      operationId: 'op-newer',
      status: 'error',
      error: { code: 'QUERY_INTERRUPTED' },
      // The run's own revision and start, and the tab's cap.
      requestRevision: 1,
      executedAt: started,
      resultLimit: 250
    });
    expect(after.requestRevision).toBe(2);
  });

  it('a mark with a start that is not an ISO time still gives a result that reads', async () => {
    const tab = await draft();
    app.sqlite
      .query('UPDATE tabs SET data = json_set(data, ?, json(?)) WHERE id = ?')
      .run('$.execution', '{"operationId":"op-odd-time","startedAt":"yesterday"}', tab.id);
    await app.mcpModels.workspaceModel.clearStaleExecutingFlags();
    const after = await providerTab(tab.id);
    expect(after.result).toMatchObject({ operationId: 'op-odd-time', status: 'error' });
    expect(dataOf(tab.id)).not.toHaveProperty('execution');
    // A date with no time parses, and the strict schema still refuses it.
    const dated = await draft();
    app.sqlite
      .query('UPDATE tabs SET data = json_set(data, ?, json(?)) WHERE id = ?')
      .run('$.execution', '{"operationId":"op-date","startedAt":"2026-10-21"}', dated.id);
    await app.mcpModels.workspaceModel.clearStaleExecutingFlags();
    expect((await providerTab(dated.id)).result).toMatchObject({
      operationId: 'op-date',
      status: 'error'
    });
  });

  it('a tab row this build cannot read keeps its mark and gets no result', async () => {
    const tab = await draft();
    const newer = {
      ...dataOf(tab.id),
      version: 99,
      execution: { operationId: 'op-2-2', startedAt: 'x' }
    };
    app.sqlite.query('UPDATE tabs SET data = ? WHERE id = ?').run(JSON.stringify(newer), tab.id);
    expect(await app.mcpModels.workspaceModel.clearStaleExecutingFlags()).toBe(0);
    expect(dataOf(tab.id)).toEqual(newer);
    expect(storedResultOf(tab.id)).toBeUndefined();
  });

  it("an error's session-only fields stay in this session's reads with data on disk too", async () => {
    const tab = await draft();
    const { payload: _payload, notices: _notices, ...base } = result('op-detail');
    const failed: SqlResult = {
      ...base,
      status: 'error',
      error: {
        code: 'DATABASE_ERROR',
        message: 'dup',
        retryable: false,
        detail: 'Key (id)=(1)',
        hint: 'h'
      }
    };
    await runs.setResult(tab.id, failed, { operationId: 'op-detail' });
    expect((await providerTab(tab.id)).result).toEqual(failed);
    expect(storedResultOf(tab.id)?.['error']).toEqual({
      code: 'DATABASE_ERROR',
      message: 'dup',
      retryable: false
    });
    forgetProviderResult(tab.id);
    expect((await providerTab(tab.id)).result).toMatchObject({ error: { code: 'DATABASE_ERROR' } });
    expect(((await providerTab(tab.id)).result as SqlResult).error?.detail).toBeUndefined();
  });

  it('a stored cap outside the route bounds reads as the default', async () => {
    const tab = await draft();
    app.sqlite
      .query('UPDATE tabs SET data = json_set(data, ?, ?) WHERE id = ?')
      .run('$.resultLimit', 50_000, tab.id);
    expect((await providerTab(tab.id)).resultLimit).toBe(1000);
  });

  it("MongoDB's sweep and its operation lookup leave a provider tab alone", async () => {
    const tab = await draft();
    const odd = { version: 1, operationId: 'op-odd', executing: true, executingOperationId: 'x' };
    app.sqlite
      .query('INSERT INTO tab_results (tab_id, result, updated_at) VALUES (?, ?, ?)')
      .run(tab.id, JSON.stringify(odd), Date.now());
    await app.mcpModels.workspaceModel.clearStaleExecutingFlags();
    expect(storedResultOf(tab.id)).toEqual(odd);
    expect(await app.workspaceRepo.findTabIdByResultOperation('op-odd')).toBeUndefined();
  });

  it('a result of an unknown version stays through the sweep, a restore and a clone', async () => {
    const tab = await draft();
    app.sqlite
      .query('INSERT INTO tab_results (tab_id, result, updated_at) VALUES (?, ?, ?)')
      .run(tab.id, '{"version":99,"rows":"kept"}', Date.now());
    app.sqlite
      .query('UPDATE tabs SET data = json_set(data, ?, json(?)) WHERE id = ?')
      .run(
        '$.execution',
        '{"operationId":"op-new-build","startedAt":"2026-10-21T00:00:00.000Z"}',
        tab.id
      );
    await app.mcpModels.workspaceModel.clearStaleExecutingFlags();
    expect(storedResultOf(tab.id)).toEqual({ version: 99, rows: 'kept' });
    expect((await providerTab(tab.id)).result).toEqual({ unavailable: 'version' });
    const clone = await app.caller.tab.clone({ id: tab.id });
    expect(storedResultOf(clone.id)).toBeUndefined();
    expect(storedResultOf(tab.id)).toEqual({ version: 99, rows: 'kept' });
  });

  it('a clone does not take the run in flight', async () => {
    const tab = await draft();
    await runs.setExecuting(tab.id, 'op-4');
    const events = watch();
    const clone = await app.caller.tab.clone({ id: tab.id });
    events.stop();
    expect(dataOf(clone.id)).not.toHaveProperty('execution');
    // Nor does the event that tells the windows about it.
    const added = events.seen.find((event) => event.type === 'workspace:tab-added');
    expect(added).toBeDefined();
    expect(JSON.stringify(added?.payload)).not.toContain('op-4');
  });

  it('a reopened tab has no executing mark and no result', async () => {
    const tab = await draft();
    await runs.setResult(tab.id, result('op-1'), { operationId: 'op-1' });
    await runs.setExecuting(tab.id, 'op-2');
    await app.caller.tab.remove({ id: tab.id });
    await app.caller.tab.restoreTab({ tabId: tab.id });
    expect(dataOf(tab.id)).not.toHaveProperty('execution');
    const reopened = await providerTab(tab.id);
    expect(reopened.execution).toBeUndefined();
    expect(reopened.result).toBeUndefined();
    // The request and its revision stay.
    expect(reopened.request).toEqual(tab.request);
  });
});

describe('a target change', () => {
  async function postgresqlProfile(name: string): Promise<string> {
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'postgresql',
        name,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host: '127.0.0.1',
          port: 1,
          database: 'shop',
          username: 'reader',
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-only'
        },
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    });
    return id;
  }

  it('a database change clears the result in the same save and tells every window', async () => {
    const tab = await draft();
    await runs.setResult(
      tab.id,
      { ...result('op-1'), requestRevision: 1 },
      { operationId: 'op-1' }
    );
    expect(storedResultOf(tab.id)).toBeDefined();
    const events = watch();
    const saved = await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: { ...tab.request, database: 'archive' }
    });
    events.stop();
    expect(saved).toEqual({ status: 'saved', requestRevision: 2 });
    expect(storedResultOf(tab.id)).toBeUndefined();
    expect(dataOf(tab.id)).toMatchObject({ requestRevision: 2, targetRevision: 2 });
    expect((await providerTab(tab.id)).result).toBeUndefined();
    expect(events.seen.map((event) => event.type)).toEqual(
      expect.arrayContaining(['workspace:tab-updated', 'tab:invalidate'])
    );
    // A text edit keeps the result: it is only a previous one.
    await runs.setResult(
      tab.id,
      { ...result('op-2'), requestRevision: 2 },
      { operationId: 'op-2' }
    );
    await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 2,
      request: { ...tab.request, database: 'archive', text: 'SELECT 2' }
    });
    expect(storedResultOf(tab.id)).toMatchObject({ operationId: 'op-2' });
    expect(dataOf(tab.id)).toMatchObject({ requestRevision: 3, targetRevision: 2 });
  });

  it('a target change forgets the session copy and answers the run to stop', async () => {
    const tab = await draft();
    // Rows the disk did not keep stay in the session.
    await runs.setResult(
      tab.id,
      { ...result('op-1'), requestRevision: 1 },
      {
        operationId: 'op-1',
        storeDocuments: false
      }
    );
    await runs.setExecuting(tab.id, 'op-2');
    const outcome = await app.mcpModels.workspaceModel.saveProviderRequest(tab.id, 1, {
      ...tab.request,
      database: 'archive'
    });
    expect(outcome).toEqual({ status: 'saved', requestRevision: 2, runToStop: 'op-2' });
    // A stored copy of op-1 would no longer take the session's rows.
    const copy = { ...result('op-1'), rowsWithheld: true } as SqlResult;
    const shown = withProviderSession({ ...(await providerTab(tab.id)), result: copy });
    expect(shown.type === 'provider-query' && shown.result).toBe(copy);
  });

  it('a text edit during a run answers no run to stop, and the run stores its result', async () => {
    const tab = await draft();
    await runs.setExecuting(tab.id, 'op-1');
    const outcome = await app.mcpModels.workspaceModel.saveProviderRequest(tab.id, 1, {
      ...tab.request,
      text: 'SELECT 2'
    });
    expect(outcome).toEqual({ status: 'saved', requestRevision: 2 });
    expect(dataOf(tab.id)).toMatchObject({ execution: { operationId: 'op-1' } });
    expect(dataOf(tab.id)).not.toHaveProperty('targetRevision');
    await runs.setResult(
      tab.id,
      { ...result('op-1'), requestRevision: 1 },
      { operationId: 'op-1' }
    );
    expect(storedResultOf(tab.id)).toMatchObject({ operationId: 'op-1' });
  });

  it("a save that names the tab's own connection is no move", async () => {
    const tab = await draft();
    await runs.setResult(
      tab.id,
      { ...result('op-1'), requestRevision: 1 },
      { operationId: 'op-1' }
    );
    // The same request on the same connection: nothing to save.
    expect(
      await app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: 1,
        request: tab.request,
        connectionId: tab.connectionId
      })
    ).toEqual({ status: 'saved', requestRevision: 1 });
    expect(storedResultOf(tab.id)).toMatchObject({ operationId: 'op-1' });
    expect(dataOf(tab.id)).not.toHaveProperty('targetRevision');
  });

  it('a run of the old target stores no result: its mark goes, its event has no result', async () => {
    const tab = await draft();
    await runs.setExecuting(tab.id, 'op-old');
    await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: { ...tab.request, schema: 'sales' }
    });
    const events = watch();
    expect(
      await runs.setResult(
        tab.id,
        { ...result('op-old'), requestRevision: 1 },
        {
          operationId: 'op-old'
        }
      )
    ).toBe(true);
    events.stop();
    expect(storedResultOf(tab.id)).toBeUndefined();
    expect(dataOf(tab.id)).not.toHaveProperty('execution');
    const complete = events.seen.find((event) => event.type === 'tab:execute-complete');
    expect(((complete?.payload ?? {}) as { tab?: ProviderQueryTab }).tab?.result).toBeUndefined();
    // A run of the new target stores its result.
    await runs.setResult(
      tab.id,
      { ...result('op-new'), requestRevision: 2 },
      {
        operationId: 'op-new'
      }
    );
    expect(storedResultOf(tab.id)).toMatchObject({ operationId: 'op-new' });
  });

  it('the restart sweep writes no interrupted read for a run of the old target', async () => {
    const tab = await draft();
    await runs.setExecuting(tab.id, 'op-old');
    await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: { ...tab.request, database: 'archive' }
    });
    // The mark keeps revision 1, the run's own.
    expect(await runs.sweep()).toBe(1);
    expect(storedResultOf(tab.id)).toBeUndefined();
    expect(dataOf(tab.id)).not.toHaveProperty('execution');
  });

  it('a move takes another PostgreSQL connection, in the data and the events; a MongoDB one is refused', async () => {
    const tab = await draft();
    const other = await postgresqlProfile(`other-${Math.random().toString(36).slice(2, 6)}`);
    await runs.setResult(
      tab.id,
      { ...result('op-1'), requestRevision: 1 },
      { operationId: 'op-1' }
    );
    const events = watch();
    expect(
      await app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: 1,
        request: tab.request,
        connectionId: other
      })
    ).toEqual({ status: 'saved', requestRevision: 2 });
    events.stop();
    expect((await providerTab(tab.id)).connectionId).toBe(other);
    expect(storedResultOf(tab.id)).toBeUndefined();
    const updated = events.seen.find((event) => event.type === 'workspace:tab-updated');
    expect(
      ((updated?.payload ?? {}) as { changes?: { connectionId?: string } }).changes?.connectionId
    ).toBe(other);
    const mongo = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({
        name: `mongo-${Math.random().toString(36).slice(2, 6)}`,
        uri: 'mongodb://127.0.0.1:1'
      })
    });
    const refused = await app.caller.providerTabs
      .updateRequest({
        tabId: tab.id,
        expectedRequestRevision: 2,
        request: tab.request,
        connectionId: mongo.id
      })
      .then(
        () => null,
        (error: { code?: string }) => error
      );
    expect(refused?.code).toBe('BAD_REQUEST');
    // A refused move changes nothing.
    expect((await providerTab(tab.id)).connectionId).toBe(other);
    const missing = await app.caller.providerTabs
      .updateRequest({
        tabId: tab.id,
        expectedRequestRevision: 2,
        request: tab.request,
        connectionId: 'no-such-profile'
      })
      .then(
        () => null,
        (error: { code?: string }) => error
      );
    expect(missing?.code).toBe('NOT_FOUND');
  });
});

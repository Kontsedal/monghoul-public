import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { tabularOf } from '@shared/providers/sql/sqlResult';
import { providerRegistry } from '@sidecar/providers/providerRegistry';
import {
  createTestSqlProvider,
  TEST_SQL,
  testSqlRequest
} from '@tests/helpers/app/testSqlProvider';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * A second SQL engine through the whole path: the test provider's draft, its read, its Explain, its
 * write with a receipt, a destructive write's review, the stored tab and result, the operation's
 * result as MCP reads it, and the export. The routes and the models are the app's own; only the
 * engine is the test's. CH01's exit: the seam takes a second engine with no change to a shared
 * route.
 */

let app: TestApp;
let dir: string;
let provider: ReturnType<typeof createTestSqlProvider>;
let connectionId: string;

/** The app's own draft routes over the runtime's SQL table. */
function tabsCaller() {
  return app.caller.providerTabs;
}

beforeEach(async () => {
  // The runtime's table holds the test provider, as the app's would hold an engine.
  app = await createTestApp(`test-sql-${Math.random().toString(36).slice(2, 8)}`, {
    sqlAdapters: ({ queryRunCoordinator, models }) => {
      provider = createTestSqlProvider({
        coordinator: queryRunCoordinator,
        tabResults: models.workspaceModel.providerTabRuns,
        receipts: models.writeReceipts
      });
      return [provider.adapter];
    }
  });
  dir = mkdtempSync(join(tmpdir(), 'monghoul-test-sql-'));
  connectionId = seedConnection(app, {
    name: 'Memory',
    uri: 'test-sql://mem',
    providerId: TEST_SQL
  });
});
afterEach(async () => {
  await app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function draft(text: string): Promise<ProviderQueryTab> {
  return tabsCaller().create({ connectionId, request: testSqlRequest(text) });
}

async function run(
  tab: ProviderQueryTab,
  operationId: string,
  extra: { explain?: boolean; writeReviewToken?: string } = {}
) {
  return tabsCaller().execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId,
    ...extra
  });
}

async function stored(tabId: string): Promise<ProviderQueryTab> {
  const tab = await app.mcpModels.workspaceModel.getTab(tabId);
  if (tab?.type !== 'provider-query') throw new Error('no provider tab');
  return tab;
}

describe('the test SQL provider through the SQL path', () => {
  it('no production registry holds a test provider', () => {
    expect(providerRegistry.ids.filter((id) => id.startsWith('test-'))).toEqual([]);
  });

  it('creates a draft of its engine and stores it with its engine', async () => {
    const tab = await draft('SELECT * FROM items');
    expect(tab).toMatchObject({
      providerId: TEST_SQL,
      request: testSqlRequest('SELECT * FROM items')
    });
    expect(await stored(tab.id)).toMatchObject({ providerId: TEST_SQL, requestRevision: 1 });
    // A request of another engine on this profile is refused.
    const wrong = await rejection<{ code: string }>(
      tabsCaller().create({
        connectionId,
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: 'mem',
          schema: null,
          text: 'SELECT 1',
          parameters: []
        }
      })
    );
    expect(wrong.code).toBe('BAD_REQUEST');
  });

  it('runs a read, stores its result with its engine, and answers it to MCP', async () => {
    const tab = await draft('SELECT * FROM items');
    const answer = await run(tab, 'op-read');
    expect(answer.status).toBe('success');
    expect(answer.result.providerId).toBe(TEST_SQL);
    expect(tabularOf(answer.result)?.rows).toEqual([
      ['1', 'one'],
      ['2', 'two']
    ]);
    const after = await stored(tab.id);
    expect(after.result && 'providerId' in after.result ? after.result.providerId : null).toBe(
      TEST_SQL
    );
    const read = await app.runtime.operationResults.read('op-read');
    expect(read).toMatchObject({ kind: 'available', providerId: TEST_SQL, status: 'success' });
    if (read.kind !== 'available') throw new Error('not available');
    const envelope = app.runtime.operationResults.envelope(read);
    expect(envelope).toMatchObject({ providerId: TEST_SQL, payloadAvailability: 'live' });
    // The run's log row names its engine: the log's request schema takes every SQL request.
    const logged = app.sqlite
      .query('SELECT provider_id FROM operation_logs WHERE operation_id = ?')
      .all('op-read') as Array<{ provider_id: string }>;
    expect(logged).toEqual([{ provider_id: TEST_SQL }]);
  });

  it('runs a plan with the Explain prefix in its place', async () => {
    const tab = await draft('SELECT * FROM items WHERE id = 1');
    const answer = await run(tab, 'op-plan', { explain: true });
    expect(answer.statement).toEqual({ sourceStartUtf16: 0, sourceEndUtf16: 32, prefixUtf16: 8 });
    expect(tabularOf(answer.result)?.columns.map((column) => column.name)).toEqual(['QUERY PLAN']);
  });

  it('runs a write once with its receipt; the same operation answers from the receipt', async () => {
    const tab = await draft("INSERT INTO items VALUES (3, 'three')");
    const answer = await run(tab, 'op-write');
    expect(answer.result).toMatchObject({
      writeOutcome: 'committed',
      affectedRows: '1',
      providerId: TEST_SQL
    });
    expect(app.runtime.writeReceipts.get('op-write')).toMatchObject({
      providerId: TEST_SQL,
      phase: 'committed',
      command: 'INSERT'
    });
    expect(provider.rows).toHaveLength(3);
    const again = await run(await stored(tab.id), 'op-write');
    expect(again.result).toMatchObject({ writeOutcome: 'committed' });
    expect(provider.rows).toHaveLength(3);
  });

  it("a destructive write needs the user's review, with the engine's labels", async () => {
    const tab = await draft('DELETE FROM items');
    const refused = await rejection<{ code: string; message: string }>(run(tab, 'op-delete'));
    expect(refused.code).toBe('BAD_REQUEST');
    expect(provider.rows).toHaveLength(2);
    const review = await tabsCaller().prepareWriteReview({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0
    });
    expect(review).toMatchObject({
      command: 'DELETE',
      reasons: ['no-where'],
      reasonLabels: ['every row (no WHERE)']
    });
    const answer = await run(tab, 'op-delete', { writeReviewToken: review.token });
    expect(answer.result).toMatchObject({ writeOutcome: 'committed', affectedRows: '2' });
    expect(provider.rows).toEqual([]);
  });

  it('exports the read as CSV', async () => {
    const tab = await draft('SELECT * FROM items');
    await run(tab, 'op-export');
    const file = join(dir, 'items.csv');
    await app.caller.export.exportSqlResult({
      tabId: tab.id,
      operationId: 'op-export',
      format: 'csv',
      grant: app.grant(file, 'write')
    });
    expect(readFileSync(file, 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/)).toEqual([
      'id,note',
      '1,one',
      '2,two'
    ]);
  });

  it('has no editor analysis, and says so', async () => {
    const refused = await rejection<{ code: string }>(
      tabsCaller().analyzeSql({
        text: 'SELECT 1',
        requestRevision: 1,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        providerId: TEST_SQL
      })
    );
    expect(refused.code).toBe('PRECONDITION_FAILED');
  });
});

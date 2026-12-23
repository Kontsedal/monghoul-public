import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { ActivityBegin } from '@sidecar/operations/operationLogsService';
import { recoverInterruptedWork } from '@sidecar/operations/restartRecovery';
import { createWriteReceipts } from '@sidecar/providers/writes/providerWriteReceiptsModel';
import { RECORDED_ROLLED_BACK_TEXT } from '@sidecar/providers/writes/writeReceiptResult';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * A start after a crash, against a real store: the tabs, the write receipts and the log rows a
 * stopped sidecar left, and the one start-up recovery the app runs over them.
 *
 * The order inside the recovery is the rule. The tab sweep settles the unfinished receipts: a
 * PostgreSQL write left `executing` inside its transaction settles `rolled-back`, because the
 * server rolled the transaction back when the session died. The log sweep reads the receipts
 * after that, so the log row says the same as the tab. In the other order the log sweep reads
 * the receipt still `executing` and ends the row `unknown`, while the tab says rolled back.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`restart-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const CONFIG: PostgresqlConfig = {
  version: 1,
  host: '127.0.0.1',
  port: 1,
  database: 'shop',
  username: 'writer',
  tls: { mode: 'disable' },
  connectTimeoutMs: 5000,
  queryTimeoutMs: 30_000,
  resultCap: 1000,
  accessMode: 'read-write'
};

async function draft(): Promise<ProviderQueryTab> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `restart-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: CONFIG,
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
      text: 'UPDATE orders SET paid = true',
      parameters: []
    }
  });
}

const row = (operationId: string, providerId = 'mongodb'): ActivityBegin =>
  ({
    operationId,
    parentOperationId: null,
    category: 'query',
    action: 'execute',
    source: 'editor',
    origin: 'user',
    providerId,
    connectionId: null,
    target: {
      kind: 'saved',
      version: 1,
      profileId: 'c1',
      configRevision: 1,
      label: 'Local',
      native: { providerId, database: 'shop' }
    },
    state: 'running'
  }) as ActivityBegin;

describe('the start-up recovery after a crash', () => {
  it('settles each lost write once, and its tab and its log row say the same', async () => {
    const owner = app.mcpModels.operationLogsModel.owner;
    const receipts = createWriteReceipts(app.db);
    const tab = await draft();
    receipts.register({
      operationId: 'op-in-tx',
      connectionId: tab.connectionId,
      providerId: 'postgresql',
      requestDigest: 'digest-op-in-tx',
      submittedDigest: 'digest-op-in-tx',
      modifiedByUser: false,
      requesterId: 'user',
      targetConnectionId: tab.connectionId,
      configRevision: 1,
      targetDatabase: 'shop',
      sourceTabId: tab.id,
      origin: 'user',
      transaction: true
    } as Parameters<typeof receipts.register>[0]);
    receipts.markExecuting('op-in-tx');
    await app.mcpModels.workspaceModel.providerTabRuns.setExecuting(tab.id, 'op-in-tx');
    // The row's own target is beside the point: the log sweep reads the receipt by the ID.
    owner.begin(row('op-in-tx'));
    // A MongoDB run that sent a write, and a read, both with no receipt.
    owner.begin(row('op-mongo-wrote'));
    owner.markWriteSent('op-mongo-wrote');
    owner.begin(row('op-read'));

    await recoverInterruptedWork({
      db: app.db,
      workspaceModel: app.mcpModels.workspaceModel,
      operationLogs: owner
    });

    const stored = (await app.caller.tab.get({ id: tab.id })) as ProviderQueryTab;
    const rows = async () =>
      (
        await app.caller.operationLogs.listActivities({
          filter: { categories: ['query'], mode: 'all' },
          pageSize: 50
        })
      ).rows;
    const state = async (operationId: string) =>
      (await rows()).find((entry) => entry.operationId === operationId)?.state;
    // The tab: the receipt's outcome, never "Run it again".
    expect(stored.result).toMatchObject({ status: 'error', writeOutcome: 'rolled-back' });
    expect(receipts.get('op-in-tx')?.phase).toBe('rolled-back');
    // The log row: the same outcome, with the same words.
    const logRow = (await rows()).find((entry) => entry.operationId === 'op-in-tx');
    expect(logRow?.state).toBe('error');
    expect(JSON.stringify(logRow)).toContain(RECORDED_ROLLED_BACK_TEXT);
    // A run with no receipt: unknown when it sent a write, interrupted when it only read.
    expect([await state('op-mongo-wrote'), await state('op-read')]).toEqual([
      'unknown',
      'interrupted'
    ]);
    // The tab lost its executing mark, and a second start changes nothing.
    expect(JSON.stringify(stored)).not.toContain('"execution"');
    await recoverInterruptedWork({
      db: app.db,
      workspaceModel: app.mcpModels.workspaceModel,
      operationLogs: owner
    });
    expect(await state('op-in-tx')).toBe('error');
  });
});

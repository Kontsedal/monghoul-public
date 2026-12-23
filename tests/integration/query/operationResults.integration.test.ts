import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { MCP_RESULT_BUDGET_BYTES } from '@shared/providers/resultEnvelope';
import { OperationRegistry } from '@sidecar/providers/run/operationRegistry';
import { createOperationResults } from '@sidecar/providers/run/operationResults';
import { forgetSessionResult } from '@sidecar/workspace/tabs/sessionResults';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * An operation's own result through the real app: tab runs through `tab.execute`, read by
 * operation ID while the tab moves on, after a simulated restart (a new registry over the same
 * store), and for a connection that keeps its documents off disk.
 */

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_it_operation_results';

let client: MongoClient;
let app: TestApp;
let connectionId: string;
let offConnectionId: string;

beforeAll(async () => {
  client = new MongoClient(URI);
  await client.connect();
  await client.db(DB).dropDatabase();
  await client
    .db(DB)
    .collection('items')
    .insertMany(Array.from({ length: 5 }, (_, n) => ({ n })) as never[]);
  app = await createTestApp('operation-results');
  connectionId = seedConnection(app, { name: 'results-conn', uri: URI });
  offConnectionId = seedConnection(app, {
    name: 'results-off',
    uri: URI,
    storeResultDocs: 'off'
  });
});

afterAll(async () => {
  await app?.cleanup();
  await client
    .db(DB)
    .dropDatabase()
    .catch(() => {});
  await client.close();
});

let count = 0;
async function newTab(connection = connectionId): Promise<string> {
  count += 1;
  const tab = await app.caller.tab.addQuery({
    connectionId: connection,
    dbName: DB,
    code: 'db.items.find()',
    title: `r-${count}`,
    panelId: app.defaultPanelId
  });
  return tab.id;
}

async function run(tabId: string, code: string, operationId: string): Promise<void> {
  await app.caller.tab.setCode({ id: tabId, code });
  await app.caller.tab.execute({ id: tabId, operationId });
}

/** A reader over the same store with an empty registry: what a new process would see. */
const afterRestart = () =>
  createOperationResults({
    queryRunCoordinator: { registry: new OperationRegistry(), runningTarget: () => undefined },
    workspaceModel: app.mcpModels.workspaceModel
  });

describe('an operation result through the app', () => {
  it('reads each run of a tab by its own operation, not the tab’s later result', async () => {
    const tabId = await newTab();
    await run(tabId, 'db.items.find({ n: 1 }).toArray()', 'op-or-1');
    await run(tabId, 'db.items.find({ n: 2 }).toArray()', 'op-or-2');

    const first = await app.runtime.operationResults.read('op-or-1');
    expect(first).toMatchObject({
      kind: 'available',
      payloadAvailability: 'live',
      target: { connectionId, database: DB, tabId }
    });
    expect(
      first.kind === 'available' && first.providerId === 'mongodb' && first.result?.value
    ).toMatchObject([{ n: 1 }]);
    expect(await app.mcpModels.workspaceModel.latestOperationId(tabId)).toBe('op-or-2');
  });

  it('after a restart reads the tab’s stored result, and nothing for the run it replaced', async () => {
    const tabId = await newTab();
    await run(tabId, 'db.items.find({ n: 3 }).toArray()', 'op-or-3');
    await run(tabId, 'db.items.find({ n: 4 }).toArray()', 'op-or-4');

    const reader = afterRestart();
    const latest = await reader.read('op-or-4');
    expect(latest).toMatchObject({ kind: 'available', payloadAvailability: 'stored' });
    expect(
      latest.kind === 'available' && latest.providerId === 'mongodb' && latest.result?.value
    ).toMatchObject([{ n: 4 }]);
    expect(await reader.read('op-or-3')).toEqual({ kind: 'unknown', operationId: 'op-or-3' });
  });

  it('answers live from the session, then suppressed, for a connection that keeps documents off disk', async () => {
    const tabId = await newTab(offConnectionId);
    await run(tabId, 'db.items.find({ n: 0 }).toArray()', 'op-or-off');

    const reader = afterRestart();
    const live = await reader.read('op-or-off');
    expect(live).toMatchObject({ kind: 'available', payloadAvailability: 'live' });
    expect(
      live.kind === 'available' && live.providerId === 'mongodb' && live.result?.value
    ).toMatchObject([{ n: 0 }]);

    forgetSessionResult(tabId);
    const suppressed = await reader.read('op-or-off');
    expect(suppressed).toMatchObject({ kind: 'available', payloadAvailability: 'suppressed' });
    if (suppressed.kind !== 'available') throw new Error('expected a result');
    expect(reader.envelope(suppressed)).toMatchObject({
      payloadAvailability: 'suppressed',
      projection: { complete: false }
    });
    expect(reader.envelope(suppressed).result).toBeUndefined();
  });

  it('projects a large run to the MCP budget, and the stored outcome stays whole', async () => {
    const tabId = await newTab();
    await run(
      tabId,
      "Array.from({ length: 2000 }, (_, i) => ({ i, pad: 'x'.repeat(1000) }))",
      'op-or-big'
    );
    const read = await app.runtime.operationResults.read('op-or-big');
    if (read.kind !== 'available') throw new Error('expected a result');
    const envelope = app.runtime.operationResults.envelope(read);

    expect(envelope.projection.complete).toBe(false);
    expect(envelope.projection.reason).toBe('output-limit');
    expect(Buffer.byteLength(JSON.stringify(envelope), 'utf8')).toBeLessThanOrEqual(
      MCP_RESULT_BUDGET_BYTES
    );
    const kept =
      ((envelope.result as { value?: unknown[] } | undefined)?.value as unknown[] | undefined)
        ?.length ?? 0;
    expect(kept + (envelope.projection.omittedItems ?? 0)).toBe(2000);
    // The run's own result holds all 2000 items: an array the script returns has no cursor cap.
    const whole =
      read.providerId === 'mongodb' ? (read.result?.value as unknown[] | undefined) : [];
    expect(whole?.length).toBe(2000);
  });
});

describe('a profile delete and the kept results', () => {
  it('drops the kept results of the deleted profile, so its operations read expired', async () => {
    const gone = seedConnection(app, { name: 'results-gone', uri: URI });
    const tab = await app.caller.tab.addQuery({
      connectionId: gone,
      dbName: DB,
      code: 'db.items.find({ n: 1 }).toArray()',
      title: 'gone',
      panelId: app.defaultPanelId
    });
    await app.caller.tab.execute({ id: tab.id, operationId: 'op-or-gone' });
    expect((await app.runtime.operationResults.read('op-or-gone')).kind).toBe('available');

    await app.caller.providerProfiles.delete({ connectionId: gone, favorites: 'keep' });

    expect(app.runtime.queryRunCoordinator.registry.lookup('op-or-gone')).toEqual({
      kind: 'expired'
    });
  });
});

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { type AddressInfo, connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AtomicEvent } from '@shared/events';
import { subscribe } from '@sidecar/platform/eventBus';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * What an import says when the server refuses documents or goes away. The driver reports both as one
 * error class, so only a real server shows that the counts are right.
 */
const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const PLAIN = `mongodb://127.0.0.1:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'import_failures';

let app: TestApp;
let client: MongoClient;

beforeAll(async () => {
  setBundlePath(resolve(process.cwd(), 'src/sidecar/index.ts'));
  if (!UP) return;
  client = new MongoClient(PLAIN);
  await client.db(DB).dropDatabase();
});
afterAll(async () => {
  if (!UP) return;
  await client.db(DB).dropDatabase();
  await client.close();
});
beforeEach(async () => {
  app = await createTestApp(`import-failures-${Math.random().toString(36).slice(2, 8)}`);
});

/** A TCP relay to the test server, whose `cut` ends every connection and takes no new one. */
async function relay(): Promise<{ uri: string; cut: () => void }> {
  const sockets: Socket[] = [];
  const server: Server = createServer((near) => {
    const far = connect(TEST_PORTS.MONGODB_PLAIN, '127.0.0.1');
    for (const socket of [near, far]) {
      sockets.push(socket);
      socket.on('error', () => {});
    }
    near.pipe(far);
    far.pipe(near);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    uri: `mongodb://127.0.0.1:${port}/?directConnection=true&serverSelectionTimeoutMS=2000`,
    cut: () => {
      server.close();
      for (const socket of sockets) socket.destroy();
    }
  };
}

const profileOf = async (uri: string) =>
  (await app.runtime.profileService.create({ name: 'Server', uri })).profile.id;

function fileOf(lines: string[]): string {
  const path = join(mkdtempSync(join(tmpdir(), 'import-failures-')), 'rows.ndjson');
  writeFileSync(path, lines.join('\n'));
  return path;
}

async function settled(operationId: string) {
  for (let wait = 0; wait < 600; wait++) {
    const operation = app.operationsModel.getAll().find(({ id }) => id === operationId);
    if (operation && operation.status !== 'running') return operation;
    await Bun.sleep(50);
  }
  throw new Error(`${operationId} did not settle`);
}

/** The toasts and the page openings the windows heard. */
let events: AtomicEvent[];
let unsubscribe: () => void = () => {};
beforeEach(() => {
  events = [];
  unsubscribe = subscribe((event) => {
    if (event.type === 'toast:show' || event.type === 'navigate-to-collection')
      events.push(event as AtomicEvent);
  });
});
afterEach(() => unsubscribe());

/** The toast about this collection: a late one of another test file arrives here too. */
const toastFor = (collection: string) =>
  events
    .flatMap((event) => (event.type === 'toast:show' ? [event.payload] : []))
    .find(({ message }) => message.includes(collection));

describe.skipIf(!UP)('an import that does not write every document', () => {
  it('fails when the connection is lost, and counts only what the server has', async () => {
    const { uri, cut } = await relay();
    const pad = 'x'.repeat(500);
    const total = 100_000;
    const lines = Array.from({ length: total }, (_, n) => JSON.stringify({ n, pad }));
    await app.caller.import.importFromJSON({
      connectionId: await profileOf(uri),
      dbName: DB,
      collectionName: 'cut',
      grant: app.grant(fileOf(lines), 'read'),
      operationId: 'cut'
    });
    const collection = client.db(DB).collection('cut');
    // More than one batch of 1,000 means the first one has its answer, so the count is not zero.
    for (let wait = 0; (await collection.countDocuments()) <= 1000 && wait < 1000; wait++) {
      await Bun.sleep(10);
    }
    cut();
    const operation = await settled('cut');
    expect(operation.status).toBe('failed');
    const said = /Stopped after ([\d,]+) imported documents: /.exec(toastFor('cut')?.message ?? '');
    const imported = Number(said?.[1]?.replaceAll(',', ''));
    const stored = await collection.countDocuments();
    // The batch in flight can be stored without an answer, so the server can hold one batch more.
    expect(imported).toBeGreaterThanOrEqual(1000);
    expect(stored - imported).toBeGreaterThanOrEqual(0);
    expect(stored - imported).toBeLessThanOrEqual(1000);
    expect(stored).toBeLessThan(total);
  }, 60_000);

  it('names the first refused document in a warning, and imports the others', async () => {
    await client.db(DB).createCollection('checked', { validator: { n: { $type: 'number' } } });
    await app.caller.import.importFromJSON({
      connectionId: await profileOf(PLAIN),
      dbName: DB,
      collectionName: 'checked',
      grant: app.grant(fileOf(['{"n":1}', '{"n":,}', '{"n":"two"}', '{"n":3}']), 'read'),
      operationId: 'checked'
    });
    const operation = await settled('checked');
    expect(operation.status).toBe('completed');
    expect(await client.db(DB).collection('checked').countDocuments()).toBe(2);
    expect(toastFor('checked')).toMatchObject({ level: 'warning' });
    expect(toastFor('checked')?.message).toStartWith(
      'Imported 2 documents into checked. 2 failed. First error: Record 2: '
    );
  }, 60_000);

  it('opens a new collection also when it skipped duplicates', async () => {
    await app.caller.import.importFromJSON({
      connectionId: await profileOf(PLAIN),
      dbName: DB,
      collectionName: 'fresh',
      grant: app.grant(fileOf(['{"_id":1}', '{"_id":1}']), 'read'),
      operationId: 'fresh'
    });
    await settled('fresh');
    expect(toastFor('fresh')).toEqual({
      message: 'Imported 1 document into fresh, 1 skipped as duplicates',
      level: 'success'
    });
    expect(events.map((event) => event.type)).toContain('navigate-to-collection');
  }, 60_000);
});

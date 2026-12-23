import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { DatabaseMap } from '@shared/databaseMap/databaseMap';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The Database Map of a SQLite file through the routes: the nodes, the declared lines (a key that
 * names the parent's primary key too), the finding of a key with no index, Likely lines that a Scan
 * checks and makes Verified, a link that follows a key (a text value finds an integer), and a view
 * over a dropped table that leaves the rest of the map whole.
 */

let app: TestApp;
let dir = '';
let seed = '';
let file = '';
let count = 0;

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-map-'));
  seed = join(dir, 'seed.db');
  const db = new Database(seed, { create: true });
  db.run('CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT UNIQUE, data JSON)');
  db.run(
    'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers (id), note)'
  );
  db.run(
    'CREATE TABLE items (order_id INTEGER, sku TEXT, qty, PRIMARY KEY (order_id, sku), FOREIGN KEY (order_id) REFERENCES orders)'
  );
  db.run('CREATE TABLE events (id INTEGER PRIMARY KEY, customer_id INTEGER, ref TEXT)');
  db.run('CREATE VIEW recent AS SELECT * FROM orders');
  db.run(
    "WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 20) INSERT INTO customers (id, email, data) SELECT i, 'c' || i || '@x', '{\"n\": ' || i || '}' FROM c"
  );
  db.run(
    'WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 50) INSERT INTO orders (customer_id) SELECT 1 + i % 20 FROM c'
  );
  db.run(
    "WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 60) INSERT INTO events (customer_id, ref) SELECT 1 + i % 20, 'r' || i FROM c"
  );
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-map-${Math.random().toString(36).slice(2, 8)}`);
  file = join(dir, `copy-${++count}.db`);
  copyFileSync(seed, file);
});
afterEach(() => app.cleanup());

async function profile() {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: `Map ${++count}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return view.id;
}

const lineFrom = (map: DatabaseMap, from: string) =>
  map.relationships.find((line) => `${line.source.collection}.${line.source.path}` === from);

describe('the Database Map of SQLite', () => {
  it('draws the tables, the views and the declared keys, with the finding of a key with no index', async () => {
    const connectionId = await profile();
    const map = await app.caller.databaseMap.get({ connectionId, dbName: 'main' });
    expect(map.providerId).toBe('sqlite');
    expect(map.collections.map((node) => [node.name, node.kind]).sort()).toEqual([
      ['customers', 'table'],
      ['events', 'table'],
      ['items', 'table'],
      ['orders', 'table'],
      ['recent', 'view']
    ]);
    const orders = map.collections.find((node) => node.name === 'orders');
    expect(orders?.relation).toEqual({ schema: 'main', name: 'orders' });
    // A column with no declared type shows `(none)`.
    expect(orders?.fields.find((field) => field.path === 'note')?.type).toBe('(none)');
    expect(lineFrom(map, 'orders.customer_id')).toMatchObject({
      tier: 'verified',
      origin: 'catalog',
      target: { collection: 'customers', path: 'id' }
    });
    // A key that names no column ends at the parent's primary key.
    expect(lineFrom(map, 'items.order_id')).toMatchObject({
      tier: 'verified',
      target: { collection: 'orders', path: 'id' }
    });
    const findings = map.findings.map((finding) => finding.id);
    expect(findings).toContain('foreign-key-no-index:orders:customer_id → customers');
    // The composite primary key leads with order_id, so items needs no index.
    expect(findings.some((id) => id.startsWith('foreign-key-no-index:items'))).toBe(false);
    expect(lineFrom(map, 'events.customer_id')).toMatchObject({
      tier: expect.stringMatching(/likely|possible/),
      origin: 'scan',
      target: { collection: 'customers', path: 'id' }
    });
  });

  it('a Scan checks the Likely line and makes it Verified; a link follows a key by its text', async () => {
    const connectionId = await profile();
    const target = { connectionId, dbName: 'main' };
    await app.caller.databaseMap.get(target);
    await app.caller.databaseMap.startScan({ ...target, sampleSize: 100 });
    let after: DatabaseMap | undefined;
    for (let i = 0; i < 100; i++) {
      after = await app.caller.databaseMap.get(target);
      if (
        after.scan?.status !== 'running' &&
        lineFrom(after, 'events.customer_id')?.evidence?.values
      ) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(lineFrom(after as DatabaseMap, 'events.customer_id')).toMatchObject({
      tier: 'verified',
      evidence: { values: { tested: 20, matched: 20 } }
    });
    const found = await app.caller.databaseMap.followReference({
      ...target,
      collection: 'customers',
      path: 'id',
      columns: ['id'],
      value: '7'
    });
    expect(found.document).toMatchObject({ id: 7, email: 'c7@x' });
    const none = await app.caller.databaseMap.followReference({
      ...target,
      collection: 'customers',
      path: 'id',
      columns: ['id'],
      value: 'abc'
    });
    expect(none.document).toBeNull();
  });

  it('a view over a dropped table has a gap and no columns; the tables stay whole', async () => {
    const db = new Database(file);
    db.run('CREATE TABLE gone (a INTEGER)');
    db.run('CREATE VIEW broken AS SELECT a FROM gone');
    db.run('DROP TABLE gone');
    db.close();
    const connectionId = await profile();
    const map = await app.caller.databaseMap.get({ connectionId, dbName: 'main' });
    expect(map.collections.find((node) => node.name === 'broken')?.fields).toEqual([]);
    expect(map.scan?.gaps).toContainEqual(
      expect.objectContaining({ collection: 'broken', kind: 'error' })
    );
    expect(lineFrom(map, 'orders.customer_id')?.tier).toBe('verified');
  });

  it("a result's columns name their table, so a cell links to its parent row", async () => {
    const connectionId = await profile();
    const target = { connectionId, dbName: 'main' };
    const run = async (text: string, operationId: string) => {
      const tab = await app.caller.providerTabs.create({
        connectionId,
        request: {
          version: 1,
          providerId: 'sqlite',
          kind: 'sql',
          database: 'main',
          schema: null,
          text,
          parameters: []
        }
      });
      const done = await app.caller.providerTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId
      });
      expect(done.status).toBe('success');
      return app.caller.providerTabs.resultSources({ tabId: tab.id, operationId });
    };
    const sources = await run('SELECT * FROM orders LIMIT 10', 'sqlite-lookup-1');
    expect(Object.values(sources)).toContainEqual({ collection: 'orders', column: 'customer_id' });
    // The declared key is a line the result's column starts, so the cell links.
    const hints = await app.caller.databaseMap.getHints(target);
    expect(
      hints.relationships.find(
        (hint) => hint.source.collection === 'orders' && hint.source.path === 'customer_id'
      )
    ).toMatchObject({ target: { collection: 'customers', path: 'id' } });
    // A join names no source, so no cell links.
    expect(
      await run(
        'SELECT * FROM orders JOIN customers ON customers.id = orders.customer_id',
        'sqlite-lookup-2'
      )
    ).toEqual({});
  });

  it('opens a Map tab for a SQLite profile', async () => {
    const connectionId = await profile();
    const tab = await app.caller.tab.openDatabaseMap({
      connectionId,
      dbName: 'main',
      title: 'Map: Local'
    });
    expect(tab).toBeDefined();
  });
});

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { writeSqliteDemo } from '../../../../scripts/lib/demoSeeds/sqliteDemo';

/**
 * The SQLite demo file opens in the app: its seed writes a file the routes read, its map has the
 * lines and the finding the seed names, and a table's Schema samples it.
 */

let app: TestApp;
let dir = '';
let file = '';

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-demo-'));
  file = writeSqliteDemo(join(dir, 'shop.sqlite')).path;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-demo-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

describe('the SQLite demo file', () => {
  it('opens; its map has the declared and Likely lines and the finding; Schema samples it', async () => {
    const view = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'sqlite',
        name: 'Demo shop',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
        file: { grant: app.grant(file, 'read'), intent: 'open' }
      }
    });
    const map = await app.caller.databaseMap.get({ connectionId: view.id, dbName: 'main' });
    const names = map.collections.map((node) => node.name);
    expect(names).toEqual(
      expect.arrayContaining(['customers', 'orders', 'order_items', 'products', 'customer_totals'])
    );
    // The full-text table is virtual: no node, and the map says so.
    expect(names).not.toContain('review_search');
    const line = (from: string) =>
      map.relationships.find((l) => `${l.source.collection}.${l.source.path}` === from);
    expect(line('orders.customer_id')).toMatchObject({ tier: 'verified', origin: 'catalog' });
    expect(line('order_items.product_id')?.target.collection).toBe('products');
    expect(line('reviews.customer_id')).toMatchObject({ origin: 'scan' });
    expect(map.findings.map((finding) => finding.id)).toContain(
      'foreign-key-no-index:orders:customer_id → customers'
    );
    const schema = await app.caller.sqlSchema.analyze({
      connectionId: view.id,
      locator: { version: 1, providerId: 'sqlite', kind: 'table', name: 'orders' },
      sampleSize: 100,
      operationId: 'demo-schema'
    });
    expect(schema.documentCount).toBe(1500);
    expect(schema.sampling).toMatchObject({ method: 'random' });
  });
});

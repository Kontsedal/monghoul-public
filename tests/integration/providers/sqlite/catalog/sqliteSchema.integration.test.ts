import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Schema Analysis of a SQLite table and view through the routes: a table that holds more rows than
 * the sample is read in a random order with its count as the estimate; a small table is read whole;
 * a view is read from its first rows with no count.
 */

let app: TestApp;
let dir = '';
let file = '';
let count = 0;

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-schema-'));
  file = join(dir, 'schema.db');
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE big (id INTEGER PRIMARY KEY, n INTEGER, s TEXT)');
  db.run(
    "WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 3000) INSERT INTO big (n, s) SELECT i, 'r' || i FROM c"
  );
  db.run('CREATE TABLE small (a TEXT)');
  db.run("INSERT INTO small VALUES ('x'), ('y')");
  db.run('CREATE VIEW v AS SELECT n FROM big');
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-schema-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile() {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: `Schema ${++count}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return view.id;
}

const locator = (kind: 'table' | 'view', name: string) => ({
  version: 1 as const,
  providerId: 'sqlite' as const,
  kind,
  name
});

describe('Schema Analysis of SQLite', () => {
  it('samples a large table at random, with its count as the estimate', async () => {
    const connectionId = await profile();
    const schema = await app.caller.sqlSchema.analyze({
      connectionId,
      locator: locator('table', 'big'),
      sampleSize: 100,
      operationId: `schema-${++count}`
    });
    expect(schema.sampling).toMatchObject({ method: 'random' });
    expect(schema.documentCount).toBe(3000);
    expect(schema.sampleSize).toBe(100);
    expect(schema.fields.map((field) => field.name)).toEqual(['id', 'n', 's']);
  });

  it('reads a small table whole, and a view from its first rows with no count', async () => {
    const connectionId = await profile();
    const small = await app.caller.sqlSchema.analyze({
      connectionId,
      locator: locator('table', 'small'),
      sampleSize: 100,
      operationId: `schema-${++count}`
    });
    expect(small.sampling).toMatchObject({ method: 'first-rows' });
    expect(small.documentCount).toBe(2);
    expect(small.sampleSize).toBe(2);
    const view = await app.caller.sqlSchema.analyze({
      connectionId,
      locator: locator('view', 'v'),
      sampleSize: 50,
      operationId: `schema-${++count}`
    });
    expect(view.sampling).toMatchObject({ method: 'first-rows' });
    expect(view.documentCount).toBeUndefined();
    expect(view.sampleSize).toBe(50);
  });
});

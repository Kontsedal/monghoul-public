import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The SQLite procedures of providerCatalog: the file's listing through the cache, an object's
 * details and DDL, a pin with its state, the palette's cached rows, and the refusals. A file that
 * cannot be read answers what the cache kept, with the reason.
 */

let app: TestApp;
let dir = '';
let seed = '';
let file = '';
let profileId = '';
type TrpcError = { code: string; message: string };

const table: SqliteLocator = { version: 1, providerId: 'sqlite', kind: 'table', name: 'items' };

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-catalog-routes-'));
  seed = join(dir, 'seed.db');
  const db = new Database(seed, { create: true });
  db.run('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT UNIQUE)');
  db.run('CREATE VIEW names AS SELECT name FROM items');
  db.run('CREATE INDEX items_name ON items (name)');
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-catalog-routes-${Math.random().toString(36).slice(2, 8)}`);
  file = join(dir, `copy-${Math.random().toString(36).slice(2, 8)}.db`);
  copyFileSync(seed, file);
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: 'Local',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  profileId = view.id;
});
afterEach(() => app.cleanup());

describe('the SQLite catalog routes', () => {
  it('lists every object of the file, and a second listing answers from the cache', async () => {
    const page = await app.caller.providerCatalog.sqliteListChildren({
      connectionId: profileId,
      refresh: false
    });
    expect(page).toMatchObject({ providerId: 'sqlite', complete: true, coverage: 'complete' });
    // The autoindex of the UNIQUE constraint is SQLite's and stays out.
    expect(page.items.map((item) => `${item.kind}:${item.name}`)).toEqual([
      'table:items',
      'index:items_name',
      'view:names'
    ]);
    expect(page.items[0]).toMatchObject({ parentKey: 'root', hasChildren: false });
    expect(page.items[0]?.id).toStartWith('pr:');
    const again = await app.caller.providerCatalog.sqliteListChildren({
      connectionId: profileId,
      refresh: false
    });
    expect(again.listedAt).toBe(page.listedAt);
  });

  it('a file that cannot be read answers the cached objects and the reason', async () => {
    await app.caller.providerCatalog.sqliteListChildren({
      connectionId: profileId,
      refresh: false
    });
    await app.runtime.sqliteContexts.close(profileId);
    // Windows keeps the file locked until the killed host process has exited.
    for (let tries = 0; ; tries++) {
      try {
        rmSync(file);
        break;
      } catch (error) {
        if (tries >= 40) throw error;
        await Bun.sleep(50);
      }
    }
    const page = await app.caller.providerCatalog.sqliteListChildren({
      connectionId: profileId,
      refresh: true
    });
    expect(page.items.map((item) => item.name)).toEqual(['items', 'items_name', 'names']);
    expect(page.coverage).toBe('stale');
    expect(page.listingError).toBeString();
  });

  it('a table named "" is listed, fresh and from the cache', async () => {
    const db = new Database(file);
    db.run('CREATE TABLE "" (a)');
    db.close();
    const names = async (refresh: boolean) =>
      (
        await app.caller.providerCatalog.sqliteListChildren({ connectionId: profileId, refresh })
      ).items.map((item) => `${item.kind}:${item.name}`);
    expect(await names(true)).toContain('table:');
    expect(await names(false)).toContain('table:');
    const described = await app.caller.providerCatalog.sqliteDescribe({
      connectionId: profileId,
      locator: { ...table, name: '' }
    });
    expect(described.columns.map((column) => column.name)).toEqual(['a']);
  });

  it("describes an object and answers its CREATE text; a constraint's index has none", async () => {
    const described = await app.caller.providerCatalog.sqliteDescribe({
      connectionId: profileId,
      locator: table
    });
    expect(described.columns.map((column) => column.name)).toEqual(['id', 'name']);
    const ddl = await app.caller.providerCatalog.sqliteDdl({
      connectionId: profileId,
      locator: table
    });
    expect(ddl).toEqual({
      text: 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT UNIQUE)',
      truncated: false
    });
    const auto = await rejection<TrpcError>(
      app.caller.providerCatalog.sqliteDdl({
        connectionId: profileId,
        locator: { ...table, kind: 'index', name: 'sqlite_autoindex_items_1' }
      })
    );
    expect(auto.code).toBe('NOT_FOUND');
  });

  it('a missing object and an unknown profile are NOT_FOUND', async () => {
    const missing = await rejection<TrpcError>(
      app.caller.providerCatalog.sqliteDescribe({
        connectionId: profileId,
        locator: { ...table, name: 'nothing' }
      })
    );
    expect(missing.code).toBe('NOT_FOUND');
    const unknown = await rejection<TrpcError>(
      app.caller.providerCatalog.sqliteListChildren({ connectionId: 'no-such-id', refresh: false })
    );
    expect(unknown.code).toBe('NOT_FOUND');
  });

  it('pins an object with its state from the cache, lists it, and unpins it', async () => {
    await app.caller.providerCatalog.sqliteListChildren({
      connectionId: profileId,
      refresh: false
    });
    const pinned = await app.caller.providerCatalog.sqlitePin({
      connectionId: profileId,
      locator: table
    });
    expect(pinned.created).toBe(true);
    const again = await app.caller.providerCatalog.sqlitePin({
      connectionId: profileId,
      locator: table
    });
    expect(again).toEqual({ pinId: pinned.pinId, created: false });
    const pins = await app.caller.providerCatalog.listPins();
    expect(pins.filter((pin) => pin.connectionId === profileId)).toMatchObject([
      { providerId: 'sqlite', displayName: 'items', state: 'available', locator: table }
    ]);
    const removed = await app.caller.providerCatalog.unpin({ pinId: pinned.pinId });
    expect(removed.pinId).toBe(pinned.pinId);
  });

  it("the palette's cached rows come from the cache only", async () => {
    const read = (input: { connectionId?: string; pageSize: number; cursor?: string }) =>
      app.caller.providerCatalog.listCachedResources({ providerId: 'sqlite', ...input });
    const before = await read({ pageSize: 10 });
    expect(before.items).toEqual([]);
    await app.caller.providerCatalog.sqliteListChildren({
      connectionId: profileId,
      refresh: false
    });
    const after = await read({ connectionId: profileId, pageSize: 2 });
    expect(after.items.map((row) => row.item.name)).toEqual(['items', 'items_name']);
    // The cursor is opaque, and the next page takes it back as it came.
    expect(after.nextCursor).toEqual(expect.any(String));
    const next = await read({
      connectionId: profileId,
      pageSize: 2,
      cursor: after.nextCursor as string
    });
    expect(next.items.length).toBeGreaterThan(0);
  });
});

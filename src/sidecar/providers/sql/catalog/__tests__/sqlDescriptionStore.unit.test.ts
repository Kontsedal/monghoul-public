import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  createBackgroundDescribe,
  RECENT_DESCRIBE_MS
} from '@sidecar/providers/sql/catalog/backgroundDescribe';
import { SqlDescriptionStore } from '@sidecar/providers/sql/catalog/sqlDescriptionStore';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * The stored Browse part of each SQL object's description: a read takes the row of the revision it
 * names only, an older revision never replaces a newer one and a newer one removes the older rows,
 * a profile delete or a DDL removes the profile's rows, and a store failure never throws.
 */

const { db, sqlite, path } = createTestDatabase('provider-descriptions');
const store = new SqlDescriptionStore(db);

interface Browse {
  sql: string;
}
const isBrowse = (value: unknown): value is Browse =>
  !!value && typeof (value as { sql?: unknown }).sql === 'string';

const save = (revision: number, sql: string, locatorKey = 'k1', connectionId = 'c1') =>
  store.save({
    connectionId,
    providerId: 'postgresql',
    revision,
    locatorKey,
    browse: { sql },
    describedAt: 1000 + revision
  });
const load = (revision: number, locatorKey = 'k1') =>
  store.load('c1', revision, locatorKey, isBrowse);
const count = () =>
  (sqlite.query('SELECT count(*) AS n FROM provider_descriptions').get() as { n: number }).n;

beforeEach(() => {
  sqlite.exec('DELETE FROM provider_descriptions');
  sqlite.exec('DELETE FROM connections');
  const now = Date.now();
  sqlite
    .prepare(
      "INSERT INTO connections (id, name, uri, sort_order, created_at, updated_at) VALUES ('c1', 'c1', 'mongodb://h', 0, ?, ?)"
    )
    .run(now, now);
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('the stored Browse parts', () => {
  it('reads back what a describe stored, at its revision only, with its time', () => {
    expect(load(3)).toBeNull();
    save(3, 'SELECT id FROM t');
    expect(load(3)).toEqual({ browse: { sql: 'SELECT id FROM t' }, describedAt: 1003 });
    // A profile edit raises the revision: the old copy does not count.
    expect(load(4)).toBeNull();
    expect(load(3, 'k2')).toBeNull();
    // Only the Browse part is on disk.
    const row = sqlite.query('SELECT description FROM provider_descriptions').get() as {
      description: string;
    };
    expect(JSON.parse(row.description)).toEqual({ browse: { sql: 'SELECT id FROM t' } });
  });

  it('a newer describe replaces the copy and removes older rows; an older one does not replace', () => {
    save(3, 'a');
    save(3, 'b', 'k2');
    save(3, 'c');
    expect(load(3)?.browse.sql).toBe('c');
    save(4, 'd');
    // The revision 3 row of k2 is gone with the newer save.
    expect(count()).toBe(1);
    // A describe of the old revision that ends late keeps the newer copy.
    save(3, 'stale');
    expect(load(4)?.browse.sql).toBe('d');
    expect(load(3)).toBeNull();
  });

  it("a profile delete, and a DDL's forgetProfile, remove the profile's copies", () => {
    save(3, 'a');
    save(3, 'b', 'k2');
    store.forgetProfile('c1');
    expect(count()).toBe(0);
    save(3, 'a');
    sqlite.exec("DELETE FROM connections WHERE id = 'c1'");
    expect(count()).toBe(0);
  });

  it('a save for a deleted profile does not throw; a row that does not read is no row', () => {
    expect(() => save(3, 'a', 'k1', 'gone')).not.toThrow();
    expect(count()).toBe(0);
    for (const text of ['not json', '{}', '{"browse": {"sql": 1}}', 'null']) {
      sqlite
        .prepare(
          "INSERT OR REPLACE INTO provider_descriptions (connection_id, locator_key, provider_id, config_revision, description, described_at) VALUES ('c1', 'k1', 'postgresql', 3, ?, 1)"
        )
        .run(text);
      expect(load(3)).toBeNull();
    }
  });
});

describe('the background describe', () => {
  it('runs one describe of an object at a time, and none while the stored part is recent', async () => {
    let now = 100_000;
    const run = createBackgroundDescribe(() => now);
    const calls: string[] = [];
    let finish = () => {};
    const describe = (key: string) => () => {
      calls.push(key);
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    };
    run('a', null, describe('a'));
    run('a', null, describe('a'));
    expect(calls).toEqual(['a']);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    run('a', now - RECENT_DESCRIBE_MS + 1, describe('a'));
    expect(calls).toEqual(['a']);
    now += RECENT_DESCRIBE_MS;
    run('a', 100_000 - RECENT_DESCRIBE_MS + 1, describe('a'));
    expect(calls).toEqual(['a', 'a']);
  });
});

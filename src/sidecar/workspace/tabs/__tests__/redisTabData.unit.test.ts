import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { RedisTab } from '@shared/types';
import { TabUnavailableError } from '@sidecar/providers/providerUnavailable';
import {
  decodeRedisTabData,
  encodeRedisTabData,
  REDIS_TAB_VERSION,
  type RedisTabFields,
  redisRowTarget
} from '@sidecar/workspace/tabs/redisTabData';
import { cloneTab } from '@sidecar/workspace/tabs/tabLifecycle';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

/**
 * A Redis tab's `tabs.data` row: the decoder needs the version, the provider, a connection, a
 * database index and a view; each view field falls back alone.
 */

const stored = (): Record<string, unknown> => ({
  version: REDIS_TAB_VERSION,
  connectionId: 'r1',
  providerId: 'redis',
  database: '2',
  view: 'console',
  origin: 'mcp',
  keys: { pattern: 'user:*', typeFilter: 'hash', listMode: 'grouped', separator: ':' },
  console: {
    text: 'HGETALL user:1',
    requestRevision: 4,
    editorState: { selectionStart: 1, selectionEnd: 3, scrollTop: 0 },
    editorSplitSize: 40,
    resultFullscreen: 'tab',
    resultView: 'tree'
  }
});

describe('decodeRedisTabData', () => {
  it('reads a good row as it was, with no version field', () => {
    const { version: _version, ...fields } = stored();
    expect(decodeRedisTabData(stored(), 't1')).toEqual(fields as never);
  });

  it('reads a row with no version, provider, connection, index or view as unavailable', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ ...stored(), version: 2 }, 'version'],
      [{ ...stored(), providerId: 'postgresql' }, 'provider'],
      [{ ...stored(), connectionId: '' }, 'request'],
      [{ ...stored(), database: '00' }, 'request'],
      [{ ...stored(), database: 3 }, 'request'],
      [{ ...stored(), view: 'stream' }, 'request']
    ];
    for (const [row, reason] of cases) {
      const tab = decodeRedisTabData(row, 't1');
      expect({ row, unavailable: tab.unavailable }).toEqual({ row, unavailable: reason as never });
      // The stored text stays readable, and no write can match the revision.
      expect(tab.console).toEqual({ text: 'HGETALL user:1', requestRevision: 0 });
      expect(tab.database).toBe('');
    }
  });

  it('gives an unreadable row with no text its stored payload as JSON', () => {
    const tab = decodeRedisTabData('not an object', 't1');
    expect(tab.unavailable).toBe('version');
    expect(tab.console?.text).toBe('"not an object"');
    expect(tab.connectionId).toBe('');
  });

  it('falls back one field at a time', () => {
    const tab = decodeRedisTabData(
      {
        ...stored(),
        origin: 'robot',
        keys: { pattern: 7, typeFilter: 'has space', listMode: 'tree', separator: '::' },
        console: { text: 'PING', requestRevision: 0, resultView: 'graph', editorSplitSize: 140 },
        execution: { operationId: '', startedAt: 'yesterday' }
      },
      't1'
    );
    expect(tab.unavailable).toBeUndefined();
    expect(tab.origin).toBeUndefined();
    expect(tab.keys).toEqual({ pattern: '*', listMode: 'list' });
    expect(tab.console).toEqual({ text: 'PING', requestRevision: 1 });
    expect(tab.execution).toBeUndefined();
    expect(tab.database).toBe('2');
  });

  it('reads a key browser with no console, and keeps a run in flight', () => {
    const { console: _console, ...keysOnly } = stored();
    const execution = { operationId: 'op-1', startedAt: '2026-10-31T09:00:00.000Z' };
    const tab = decodeRedisTabData({ ...keysOnly, view: 'keys', execution }, 't1');
    expect(tab.view).toBe('keys');
    expect(tab.console).toBeUndefined();
    expect(tab.execution).toEqual(execution);
  });

  it('reads a row nested past the bound as unavailable, with no stack overflow', () => {
    let deep: unknown = 'x';
    for (let level = 0; level < 100_000; level++) deep = { a: deep };
    const tab = decodeRedisTabData({ ...stored(), keys: deep }, 't1');
    expect(tab.unavailable).toBe('request');
    expect(tab.console?.text).toBe('The stored tab nests too deep to show.');
    expect(redisRowTarget({ ...stored(), keys: deep })).toBeNull();
  });

  it("names a row's target by the decoder's rules", () => {
    expect(redisRowTarget(stored())).toEqual({ connectionId: 'r1', database: '2' });
    expect(redisRowTarget({ ...stored(), connectionId: '' })).toBeNull();
    expect(redisRowTarget({ ...stored(), view: 'stream' })).toBeNull();
    expect(redisRowTarget({ ...stored(), version: 2 })).toBeNull();
    expect(redisRowTarget('text')).toBeNull();
  });

  it('round-trips through the encoder, which writes no run in flight', () => {
    const tab = decodeRedisTabData(stored(), 't1');
    const execution = { operationId: 'op-1', startedAt: '2026-10-31T09:00:00.000Z' };
    const encoded = encodeRedisTabData({ ...tab, execution } as RedisTabFields);
    expect(encoded).toEqual(stored());
    expect(decodeRedisTabData(encoded, 't1')).toEqual(tab);
  });
});

describe('a Redis tab in the repository', () => {
  let dbPath: string;
  let repo: WorkspaceRepository;
  let sqlite: ReturnType<typeof createTestDatabase>['sqlite'];

  beforeEach(() => {
    const ctx = createTestDatabase('redis-tab-row');
    dbPath = ctx.path;
    sqlite = ctx.sqlite;
    repo = new WorkspaceRepository(ctx.db);
    ctx.sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, NULL, ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  const tab = (): RedisTab =>
    ({
      id: 'redis-1',
      type: 'redis',
      title: 'Redis console',
      order: 0,
      active: false,
      panelId: 'p1',
      connectionId: 'r1',
      providerId: 'redis',
      database: '0',
      view: 'console',
      console: { text: 'PING', requestRevision: 1 },
      favoriteId: 'never-stored'
    }) as RedisTab & { favoriteId: string };

  it('creates the row, reads it back with its type, and stores its favorite link', async () => {
    await repo.createTab(tab());

    const read = (await repo.getTab('redis-1')) as RedisTab | null;

    expect(read?.type).toBe('redis');
    expect(read?.connectionId).toBe('r1');
    expect(read?.console).toEqual({ text: 'PING', requestRevision: 1 });
    expect(read?.result).toBeUndefined();
    const row = sqlite.query("SELECT favorite_id, data FROM tabs WHERE id = 'redis-1'").get() as {
      favorite_id: string | null;
      data: string;
    };
    expect(row.favorite_id).toBe('never-stored');
    expect(read?.favoriteId).toBe('never-stored');
    expect(JSON.parse(row.data)).toEqual({
      version: 1,
      connectionId: 'r1',
      providerId: 'redis',
      database: '0',
      view: 'console',
      console: { text: 'PING', requestRevision: 1 }
    });
  });

  it('reads its stored result, and a result it cannot read as unavailable', async () => {
    await repo.createTab(tab());
    const result: RedisResult = {
      version: 1,
      providerId: 'redis',
      operationId: 'op-1',
      requestDigest: 'digest',
      status: 'success',
      executedAt: '2026-10-31T09:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 1,
      database: '0',
      commandClass: 'read',
      reply: { kind: 'simple', bytes: { base64: 'UE9ORw==', size: 4 } },
      completeness: { complete: true, reason: 'complete' }
    };
    const write = (value: unknown) =>
      sqlite
        .query(
          "INSERT OR REPLACE INTO tab_results (tab_id, result, updated_at) VALUES ('redis-1', ?, 0)"
        )
        .run(JSON.stringify(value));

    write(result);
    expect(((await repo.getTab('redis-1')) as RedisTab).result).toEqual(result);

    write({ ...result, reply: { kind: 'integer', text: 5 } });
    expect(((await repo.getTab('redis-1')) as RedisTab).result).toEqual({
      unavailable: 'invalid'
    });
  });

  it('refuses a MongoDB write into its row and keeps the row', async () => {
    await repo.createTab(tab());
    const before = sqlite.query("SELECT data FROM tabs WHERE id = 'redis-1'").get();

    const code = await rejection(repo.updateTab('redis-1', { code: 'db.x.find()' } as never));
    expect(code.message).toContain('is a Redis tab');
    const result = await rejection(repo.updateTab('redis-1', { result: { value: [] } } as never));
    expect(result.message).toContain('is a Redis tab');

    expect(sqlite.query("SELECT data FROM tabs WHERE id = 'redis-1'").get()).toEqual(before);
    expect(sqlite.query("SELECT 1 FROM tab_results WHERE tab_id = 'redis-1'").get()).toBeNull();
  });

  it('clones with its own revisions, no result and no run of the source', async () => {
    await repo.createTab({ ...tab(), console: { text: 'PING', requestRevision: 5 } });
    const data = JSON.parse(
      (sqlite.query("SELECT data FROM tabs WHERE id = 'redis-1'").get() as { data: string }).data
    );
    data.execution = { operationId: 'op-1', startedAt: '2026-10-31T09:00:00.000Z' };
    sqlite.query("UPDATE tabs SET data = ? WHERE id = 'redis-1'").run(JSON.stringify(data));
    sqlite
      .query("INSERT INTO tab_results (tab_id, result, updated_at) VALUES ('redis-1', ?, 0)")
      .run(JSON.stringify({ version: 1, providerId: 'redis' }));
    expect(((await repo.getTab('redis-1')) as RedisTab).execution).toBeDefined();

    const clone = (await cloneTab(repo, 'redis-1')) as RedisTab;
    const stored = (await repo.getTab(clone.id)) as RedisTab;

    for (const copy of [clone, stored]) {
      expect(copy.console).toEqual({ text: 'PING', requestRevision: 1 });
      expect(copy.result).toBeUndefined();
      expect(copy.execution).toBeUndefined();
      expect(copy.database).toBe('0');
    }
    // The source keeps its own.
    expect(((await repo.getTab('redis-1')) as RedisTab).console?.requestRevision).toBe(5);
  });

  it('does not clone a row this build cannot read', async () => {
    await repo.createTab(tab());
    sqlite
      .query("UPDATE tabs SET data = ? WHERE id = 'redis-1'")
      .run(JSON.stringify({ version: 9, connectionId: 'r1', console: { text: 'PING' } }));

    expect(await rejection(cloneTab(repo, 'redis-1'))).toBeInstanceOf(TabUnavailableError);
  });
});

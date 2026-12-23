import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import { redisCredentialText } from '@sidecar/sidebar/favoriteQueries';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Redis favorites: a console saves its text and database as a favorite, linked to the tab, syncs
 * it, edits and moves keep the request the authority, a text that sends a password is never saved,
 * and a favorite opens a console with its text and no run. No Redis server is read: a profile and a
 * console need none.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`rd-favorites-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function redisProfile(name = 'sessions'): Promise<string> {
  const profile: RedisProfileInput = {
    providerId: 'redis',
    name,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: false,
    config: {
      version: 1,
      host: '127.0.0.1',
      port: 1,
      database: 0,
      username: '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
  };
  return (await app.caller.providerProfiles.create({ profile })).id;
}

/** A console of `database` holding `text`. */
async function consoleOf(connectionId: string, text: string, database = 0): Promise<RedisTab> {
  const { tab } = await app.caller.redisTabs.openConsole({ connectionId, database });
  if (text !== '') {
    await app.caller.redisTabs.saveConsole({ tabId: tab.id, expectedRequestRevision: 1, text });
  }
  return tab;
}

const rowOf = (id: string) =>
  app.sqlite
    .query(
      'SELECT provider_id, provider_request, provider_view_state, code, db_name FROM favorite_queries WHERE id = ?'
    )
    .get(id) as Record<string, string | null>;

const linkOf = (tabId: string) =>
  (
    app.sqlite.query('SELECT favorite_id FROM tabs WHERE id = ?').get(tabId) as {
      favorite_id: string | null;
    }
  ).favorite_id;

describe('Redis favorites', () => {
  it('a console saves its request and the mirrors, linked to the tab, with no view', async () => {
    const connectionId = await redisProfile();
    const tab = await consoleOf(connectionId, 'HGETALL "user:42"', 3);
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'User' });
    const request = {
      version: 1,
      providerId: 'redis',
      kind: 'command',
      database: '3',
      text: 'HGETALL "user:42"'
    };
    expect(rowOf(favorite.id)).toEqual({
      provider_id: 'redis',
      provider_request: JSON.stringify(request),
      provider_view_state: null,
      code: 'HGETALL "user:42"',
      db_name: '3'
    });
    expect(linkOf(tab.id)).toBe(favorite.id);
    const listed = (await app.caller.favoriteQueries.getAll()).find(
      (each) => each.id === favorite.id
    );
    expect(listed).toMatchObject({ connectionId, dbName: '3', request });
    expect(listed?.providerView).toBeUndefined();
  });

  it('refuses a key browser and an empty text', async () => {
    const connectionId = await redisProfile();
    const { tab: keys } = await app.caller.redisTabs.open({ connectionId, database: 0 });
    const browser = await rejection(
      app.caller.favoriteQueries.addFromTab({ tabId: keys.id, name: 'Keys' })
    );
    expect((browser as { code?: string }).code).toBe('PRECONDITION_FAILED');
    const empty = await consoleOf(connectionId, '');
    const refused = await rejection(
      app.caller.favoriteQueries.addFromTab({ tabId: empty.id, name: 'Empty' })
    );
    expect(refused.message).toBe('Cannot save an empty command.');
  });

  it('never saves a text that sends a password, in a save, a sync or an edit', async () => {
    const connectionId = await redisProfile();
    // The refusal names the line, counted from 1, and no argument.
    for (const [text, words] of [
      ['AUTH admin hunter2', 'Line 1 sends a password, so the text is not saved. Remove it first.'],
      [
        'GET a\nCONFIG SET requirepass hunter2',
        'Line 2 sends a password, so the text is not saved. Remove it first.'
      ]
    ] as const) {
      const tab = await consoleOf(connectionId, text);
      const refused = await rejection(
        app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Secret' })
      );
      expect(refused.message).toBe(words);
      expect(refused.message).not.toContain('hunter2');
    }
    const tab = await consoleOf(connectionId, 'GET a');
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'A' });
    await app.caller.redisTabs.saveConsole({
      tabId: tab.id,
      expectedRequestRevision: 2,
      text: 'HELLO 3 AUTH admin hunter2'
    });
    const sync = await rejection(
      app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id })
    );
    expect(sync.message).toBe(redisCredentialText([0]));
    const edit = await rejection(
      app.caller.favoriteQueries.update({ id: favorite.id, code: 'ACL SETUSER u >hunter2' })
    );
    expect(edit.message).toBe(redisCredentialText([0]));
    const stored = JSON.stringify(app.sqlite.query('SELECT * FROM favorite_queries').all());
    expect(stored).not.toContain('hunter2');
  });

  it('syncs a console onto its favorite, and refuses a MongoDB favorite', async () => {
    const connectionId = await redisProfile();
    const tab = await consoleOf(connectionId, 'GET a');
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'A' });
    await app.caller.redisTabs.saveConsole({
      tabId: tab.id,
      expectedRequestRevision: 2,
      text: 'GET b'
    });
    await app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id });
    expect(rowOf(favorite.id)).toMatchObject({ code: 'GET b', db_name: '0' });
    const mongo = await app.caller.favoriteQueries.add({ name: 'M', code: 'db.x.find()' });
    const refused = await rejection(
      app.caller.favoriteQueries.syncFromTab({ favoriteId: mongo.id, tabId: tab.id })
    );
    expect((refused as { code?: string }).code).toBe('BAD_REQUEST');
    // The refusal names a console and a saved command, not a SQL draft.
    expect((refused as Error).message).toBe(
      'A Redis console saves only onto a Redis saved command.'
    );
    const gone = await rejection(
      app.caller.favoriteQueries.syncFromTab({ favoriteId: 'no-such-favorite', tabId: tab.id })
    );
    expect((gone as Error).message).toBe('Saved command not found');
  });

  it('an edit rewrites the request, a move takes an index, and a remove clears the link', async () => {
    const connectionId = await redisProfile();
    const tab = await consoleOf(connectionId, 'GET a');
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'A' });
    await app.caller.favoriteQueries.update({ id: favorite.id, code: 'TTL a' });
    expect(JSON.parse(rowOf(favorite.id)['provider_request'] ?? '{}')).toMatchObject({
      text: 'TTL a'
    });
    const other = await redisProfile('other');
    await app.caller.favoriteQueries.assignConnection({
      id: favorite.id,
      connectionId: other,
      dbName: '5'
    });
    expect(rowOf(favorite.id)).toMatchObject({ db_name: '5' });
    const bad = await rejection(
      app.caller.favoriteQueries.assignConnection({
        id: favorite.id,
        connectionId: other,
        dbName: '01'
      })
    );
    expect((bad as { code?: string }).code).toBe('BAD_REQUEST');
    expect(await app.caller.favoriteQueries.remove({ id: favorite.id })).toEqual({
      tabIds: [tab.id]
    });
    expect(linkOf(tab.id)).toBeNull();
  });

  it('a favorite opens a console with its text and its link, and runs nothing', async () => {
    const connectionId = await redisProfile();
    const source = await consoleOf(connectionId, 'HGETALL user:42', 2);
    const favorite = await app.caller.favoriteQueries.addFromTab({
      tabId: source.id,
      name: 'User'
    });
    const { tab } = await app.caller.redisTabs.openConsole({
      connectionId,
      database: 2,
      text: 'HGETALL user:42',
      title: 'User',
      favoriteId: favorite.id
    });
    expect(await app.workspaceRepo.getTab(tab.id)).toMatchObject({
      title: 'User',
      favoriteId: favorite.id,
      console: { text: 'HGETALL user:42', requestRevision: 1 }
    });
    const opened = (await app.workspaceRepo.getTab(tab.id)) as RedisTab;
    expect(opened.origin).toBeUndefined();
    expect(opened.execution).toBeUndefined();
    expect(opened.result).toBeUndefined();
    // A favorite that is missing, or names another profile, opens nothing.
    const other = await redisProfile('other');
    for (const input of [
      { connectionId, database: 2, favoriteId: 'nope' },
      { connectionId: other, database: 2, favoriteId: favorite.id }
    ]) {
      const refused = await rejection(app.caller.redisTabs.openConsole(input));
      expect((refused as { code?: string }).code).toBe('NOT_FOUND');
    }
    // Only MCP opens a console of origin mcp: the route's input refuses it.
    const origin = await rejection(
      app.caller.redisTabs.openConsole({ connectionId, database: 0, origin: 'mcp' } as never)
    );
    expect((origin as { code?: string }).code).toBe('BAD_REQUEST');
  });

  it('a clone of a linked console has no link', async () => {
    const connectionId = await redisProfile();
    const tab = await consoleOf(connectionId, 'GET a');
    await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'A' });
    const clone = await app.caller.tab.clone({ id: tab.id });
    const cloned = (await app.workspaceRepo.getTab(clone.id)) as RedisTab | null;
    expect(cloned?.type).toBe('redis');
    expect(cloned?.favoriteId).toBeUndefined();
  });
});

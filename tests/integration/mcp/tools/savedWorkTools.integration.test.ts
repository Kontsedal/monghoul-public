import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import { subscribe } from '@sidecar/platform/eventBus';
import { hasSessionPassword } from '@sidecar/providers/profile/sessionPasswords';
import { callTool, executeQuery } from '@tests/helpers/app/mcpV2';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The MCP tools that write saved work, on their v2 contracts: the favorites' one owner, `pin_set`'s
 * answer, `workspace_update`'s base revision, `tab_close`, `sidebar_tree_get` under a scope, and
 * the parts already built that the card names. The profile tools are in `dataTools.integration.test.ts` and
 * `profileCreate.integration.test.ts`.
 */

const URI = 'mongodb://localhost:27025';

describe('MCP saved-work tools', () => {
  let app: TestApp;
  let mcp: Client;
  let connectionId: string;

  beforeEach(async () => {
    app = await createTestApp(`mcp-saved-work-${Math.random().toString(36).slice(2, 8)}`);
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
    connectionId = seedConnection(app, { name: 'saved-conn', uri: URI });
  });

  afterEach(() => app.cleanup());

  const call = (name: string, args: Record<string, unknown> = {}) => callTool(mcp, name, args);

  const favorite = (name: string, conn = connectionId, dbName = 'shop') =>
    call('favorite_save', { name, connectionId: conn, dbName, code: 'db.orders.find()' });

  describe('favorites', () => {
    it('refuses an empty name, as the app does', async () => {
      const { isError, text } = await call('favorite_save', {
        name: '',
        connectionId,
        dbName: 'shop',
        code: 'x'
      });
      expect(isError).toBe(true);
      expect(text).toContain('Input validation error');
    });

    it('marks what it saves, until the user writes the text', async () => {
      const { id } = (await favorite('by an assistant')).json;
      const savedBy = async () =>
        (await app.caller.favoriteQueries.getAll()).find((one) => one.id === id)?.savedBy;
      expect(await savedBy()).toBe('assistant');
      await app.caller.favoriteQueries.update({ id, name: 'renamed' });
      expect(await savedBy()).toBe('assistant');
      await app.caller.favoriteQueries.update({ id, code: 'db.orders.find({ a: 1 })' });
      expect(await savedBy()).toBeUndefined();
    });

    it('answers not found for an unknown favorite, and removes what it names', async () => {
      const unknown = await call('favorite_remove', { id: 'no-such-favorite' });
      expect(unknown.isError).toBe(true);
      expect(unknown.text).toBe('Favorite query no-such-favorite not found');

      const saved = (await favorite('to remove')).json;
      expect((await call('favorite_remove', { id: saved.id })).isError).toBe(false);
      expect(await app.caller.favoriteQueries.getAll()).toEqual([]);
    });

    it('cannot remove a favorite the scope hides, by an ID learned elsewhere', async () => {
      const hidden = (await favorite('hidden')).json;
      await app.caller.mcp.updateSettings({
        scope: { mode: 'selected', connections: [{ connectionId: 'someone-else', databases: [] }] }
      });

      const refused = await call('favorite_remove', { id: hidden.id });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('Out of MCP scope');
      expect((await app.caller.favoriteQueries.getAll()).map((f) => f.id)).toEqual([hidden.id]);
    });
  });

  describe('profile_delete', () => {
    it('refuses a move of the saved queries to a connection the scope hides, and deletes nothing', async () => {
      const other = seedConnection(app, { name: 'outside', uri: URI });
      await app.caller.mcp.updateSettings({
        scope: { mode: 'selected', connections: [{ connectionId, databases: ['shop'] }] }
      });

      const refused = await call('profile_delete', { connectionId, favorites: { moveTo: other } });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('Out of MCP scope');
      expect((await app.profiles()).map((p) => p.id)).toContain(connectionId);
    });
  });

  describe('pin_set', () => {
    it('answers what changed, and sends an event only for a change', async () => {
      const events: Array<{ type: string; payload?: unknown }> = [];
      const off = subscribe((event) => events.push(event));
      const args = { connectionId, dbName: 'shop', collectionName: 'orders' };

      expect((await call('pin_set', { ...args, pinned: true })).json).toMatchObject({
        pinned: true,
        changed: true
      });
      expect((await call('pin_set', { ...args, pinned: true })).json).toMatchObject({
        pinned: true,
        changed: false
      });
      expect((await call('pin_set', { ...args, pinned: false })).json).toEqual({
        pinned: false,
        changed: true
      });
      expect((await call('pin_set', { ...args, pinned: false })).json).toEqual({
        pinned: false,
        changed: false
      });
      off();

      expect(events.filter((e) => e.type === 'pinnedCollections:added')).toHaveLength(1);
      expect(events.filter((e) => e.type === 'pinnedCollections:removed')).toHaveLength(1);
    });

    it('pins a real collection locator only: no argument names a virtual sidebar row', async () => {
      const { isError, text } = await call('pin_set', {
        connectionId,
        dbName: 'shop',
        collectionName: 'orders',
        pinned: true,
        group: 'system'
      });
      expect(isError).toBe(true);
      expect(text).toContain('Unrecognized key');
    });
  });

  describe('workspace_update', () => {
    async function openTab(): Promise<string> {
      return (
        await call('workspace_open', { connectionId, dbName: 'shop', code: 'db.orders.find()' })
      ).json.id;
    }

    it('writes on the current revision, and refuses a stale one with what the tab holds', async () => {
      const tabId = await openTab();
      expect((await call('tab_get', { tabId })).json.codeRevision).toBe(0);

      expect(
        (await call('workspace_update', { tabId, code: 'v1', expectedRevision: 0 })).json
      ).toEqual({ updated: true, revision: 1 });
      const stale = await call('workspace_update', { tabId, code: 'v2', expectedRevision: 0 });
      expect(stale.isError).toBe(true);
      expect(stale.json).toMatchObject({
        code: 'REQUEST_CONFLICT',
        revision: 1,
        currentCode: 'v1'
      });
      expect((await app.caller.tab.get({ id: tabId }))?.type === 'query').toBe(true);
      const tab = (await app.caller.tab.get({ id: tabId })) as { code: string };
      expect(tab.code).toBe('v1');

      // workspace_get carries the revision too.
      const workspace = (await call('workspace_get')).json;
      expect(workspace.tabs[tabId].codeRevision).toBe(1);
    });

    it('writes with no revision, and tells a missing tab from a tab that is not a query', async () => {
      const tabId = await openTab();
      expect((await call('workspace_update', { tabId, code: 'anyway' })).json.updated).toBe(true);
      expect((await call('workspace_update', { tabId: 'nope', code: 'x' })).text).toBe(
        'Tab not found'
      );
      const markdown = (await call('tab_open_markdown', { content: '# notes' })).json;
      expect((await call('workspace_update', { tabId: markdown.id, code: 'x' })).text).toBe(
        'Not a query tab'
      );
    });
  });

  describe('workspace_open', () => {
    it('opens a tab and runs nothing', async () => {
      const opened = (
        await call('workspace_open', { connectionId, dbName: 'shop', code: 'db.orders.find()' })
      ).json;
      expect(opened.id).toBeString();
      expect(app.operationsModel.getAll()).toEqual([]);
      expect((await call('tab_get', { tabId: opened.id })).json.latestOperationId).toBeUndefined();
    });
  });

  describe('a tab with pending grid changes', () => {
    it('tab_close, window_detach and window_reattach refuse it until its window reports none', async () => {
      const opened = (
        await call('workspace_open', { connectionId, dbName: 'shop', code: 'db.orders.find()' })
      ).json;
      await app.caller.providerMutations.setPending({ tabId: opened.id, count: 2 });
      for (const [tool, args] of [
        ['tab_close', { tabId: opened.id }],
        ['window_detach', { tabId: opened.id }],
        ['window_reattach', { tabId: opened.id }]
      ] as const) {
        const refused = await call(tool, args);
        expect(refused.isError, tool).toBe(true);
        expect(refused.json, tool).toMatchObject({ code: 'GRID_CHANGES_PENDING', pending: 2 });
      }
      expect(await app.caller.tab.get({ id: opened.id })).toBeTruthy();
      await app.caller.providerMutations.setPending({ tabId: opened.id, count: 0 });
      expect((await call('tab_close', { tabId: opened.id })).text).toBe('Tab removed');
    });
  });

  describe('tab_close', () => {
    it('refuses a tab with a query running, naming the operation, and closes it after a cancel', async () => {
      const running = executeQuery(mcp, {
        connectionId,
        dbName: 'shop',
        code: 'await sleep(5000); 1',
        title: 'Slow query',
        waitMs: 0
      });
      const answer = (await running).json;
      expect(answer.state).toBe('accepted');

      const refused = await call('tab_close', { tabId: answer.tabId });
      expect(refused.isError).toBe(true);
      expect(refused.json).toMatchObject({
        code: 'OPERATION_RUNNING',
        operationId: answer.operationId
      });
      expect(await app.caller.tab.get({ id: answer.tabId })).toBeTruthy();

      await call('operation_cancel', { operationId: answer.operationId });
      for (let i = 0; i < 50; i++) {
        if (!app.operationsModel.getAll().some((op) => op.status === 'running')) break;
        await Bun.sleep(20);
      }
      expect((await call('tab_close', { tabId: answer.tabId })).text).toBe('Tab removed');
    });

    it('refuses a tab whose query waits for review, naming the review, until the user decides', async () => {
      const previousHold = process.env['MONGHOUL_MCP_HOLD_MS'];
      process.env['MONGHOUL_MCP_HOLD_MS'] = '20';
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
      });
      try {
        const answer = (
          await executeQuery(mcp, {
            connectionId,
            dbName: 'shop',
            code: 'db.orders.deleteMany({})'
          })
        ).json;
        expect(answer.state).toBe('review-required');

        const refused = await call('tab_close', { tabId: answer.tabId });
        expect(refused.isError).toBe(true);
        expect(refused.json).toMatchObject({
          code: 'TAB_UNDER_REVIEW',
          operationId: answer.operationId
        });

        await app.caller.mcp.resolveApproval({
          approvalId: answer.approvalId,
          decision: 'rejected'
        });
        expect((await call('tab_close', { tabId: answer.tabId })).text).toBe('Tab removed');
      } finally {
        if (previousHold === undefined) delete process.env['MONGHOUL_MCP_HOLD_MS'];
        else process.env['MONGHOUL_MCP_HOLD_MS'] = previousHold;
      }
    });

    it('answers not found for a tab that is not there', async () => {
      expect((await call('tab_close', { tabId: 'nope' })).text).toBe('Tab not found');
    });
  });

  describe('sidebar_tree_get under a scope', () => {
    it('drops the favorite and pin nodes the scope hides', async () => {
      const other = seedConnection(app, { name: 'other-conn', uri: URI });
      const seen = (await favorite('seen')).json;
      const hidden = (await favorite('hidden', other)).json;
      await call('pin_set', { connectionId, dbName: 'shop', collectionName: 'a', pinned: true });
      await call('pin_set', {
        connectionId: other,
        dbName: 'shop',
        collectionName: 'b',
        pinned: true
      });
      await app.caller.mcp.updateSettings({
        scope: { mode: 'selected', connections: [{ connectionId, databases: ['shop'] }] }
      });

      const favorites = (await call('sidebar_tree_get', { section: 'favorites' })).json as Array<{
        itemId: string | null;
      }>;
      const items = favorites.map((node) => node.itemId);
      expect(items).toContain(seen.id);
      expect(items).not.toContain(hidden.id);

      const pins = (await call('pin_list')).json as Array<{ id: string }>;
      const pinNodes = (await call('sidebar_tree_get', { section: 'pinned' })).json as Array<{
        itemId: string | null;
      }>;
      expect(pinNodes.filter((node) => node.itemId).map((node) => node.itemId)).toEqual(
        pins.map((pin) => pin.id)
      );
      expect(pins).toHaveLength(1);
    });
  });

  describe('scope and safety edge cases', () => {
    const withHold = async <T>(body: () => Promise<T>): Promise<T> => {
      const previous = process.env['MONGHOUL_MCP_HOLD_MS'];
      process.env['MONGHOUL_MCP_HOLD_MS'] = '20';
      try {
        return await body();
      } finally {
        if (previous === undefined) delete process.env['MONGHOUL_MCP_HOLD_MS'];
        else process.env['MONGHOUL_MCP_HOLD_MS'] = previous;
      }
    };

    it('a delete cannot move a saved query the scope hides onto a connection that shows it', async () => {
      const target = seedConnection(app, { name: 'move-target', uri: URI });
      const hidden = (await favorite('secret query', connectionId, 'secretdb')).json;
      await app.caller.mcp.updateSettings({
        scope: {
          mode: 'selected',
          connections: [
            { connectionId, databases: ['shop'] },
            { connectionId: target, databases: null }
          ]
        }
      });

      const refused = await call('profile_delete', { connectionId, favorites: { moveTo: target } });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('Out of MCP scope');
      expect((await app.profiles()).map((p) => p.id)).toContain(connectionId);
      const listed = (await call('favorite_list')).json as Array<{ id: string }>;
      expect(listed.map((f) => f.id)).not.toContain(hidden.id);
    });

    it('a delete cannot move a visible saved query onto a database the target hides', async () => {
      const target = seedConnection(app, { name: 'narrow-target', uri: URI });
      await favorite('visible query');
      await app.caller.mcp.updateSettings({
        scope: {
          mode: 'selected',
          connections: [
            { connectionId, databases: ['shop'] },
            { connectionId: target, databases: ['other'] }
          ]
        }
      });

      const refused = await call('profile_delete', { connectionId, favorites: { moveTo: target } });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('Out of MCP scope');
      expect((await app.profiles()).map((p) => p.id)).toContain(connectionId);
    });

    it('an out-of-scope move or a hidden favorite is refused before any approval card', async () => {
      await withHold(async () => {
        const other = seedConnection(app, { name: 'outside', uri: URI });
        const hidden = (await favorite('hidden by scope')).json;
        await app.caller.mcp.updateSettings({
          toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' },
          scope: { mode: 'selected', connections: [{ connectionId: other, databases: null }] }
        });

        const removed = await call('favorite_remove', { id: hidden.id });
        expect(removed.text).toContain('Out of MCP scope');
        expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);

        await app.caller.mcp.updateSettings({
          scope: { mode: 'selected', connections: [{ connectionId, databases: null }] }
        });
        const moved = await call('profile_delete', { connectionId, favorites: { moveTo: other } });
        expect(moved.text).toContain('Out of MCP scope');
        expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
      });
    });

    it('the card of a delete that moves saved queries says so', async () => {
      await withHold(async () => {
        const target = seedConnection(app, { name: 'move-here', uri: URI });
        await app.caller.mcp.updateSettings({
          toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
        });
        await call('profile_delete', { connectionId, favorites: { moveTo: target } });
        const [pending] = await app.caller.mcp.listPendingApprovals();
        expect(pending?.presentation?.consequence).toContain('moves its saved queries');
      });
    });

    it('an addFromTab whose save fails links nothing', async () => {
      const tabId = (
        await call('workspace_open', { connectionId, dbName: 'shop', code: 'db.a.find()' })
      ).json.id;
      // The store has no failure a test can cause, so the model's save fails once. That is the
      // step between reading the tab and linking it, where a refusal must leave no link.
      const save = spyOn(app.mcpModels.favoriteQueriesModel, 'add').mockRejectedValueOnce(
        new Error('database is locked')
      );
      try {
        const error = await rejection<Error>(
          app.caller.favoriteQueries.addFromTab({ tabId, name: 'kept' })
        );
        expect(error.message).toContain('database is locked');
      } finally {
        save.mockRestore();
      }
      expect(await app.caller.favoriteQueries.getAll()).toHaveLength(0);
      expect(
        ((await app.caller.tab.get({ id: tabId })) as { favoriteId?: string }).favoriteId
      ).toBeUndefined();
    });

    it('a kept favorite with no connection is hidden and cannot be removed under a scope', async () => {
      const other = seedConnection(app, { name: 'gone', uri: URI });
      const kept = (await favorite('kept', other)).json;
      await call('profile_delete', { connectionId: other });
      await app.caller.mcp.updateSettings({
        scope: { mode: 'selected', connections: [{ connectionId, databases: null }] }
      });

      const nodes = (await call('sidebar_tree_get', { section: 'favorites' })).json as Array<{
        itemId: string | null;
      }>;
      expect(nodes.map((n) => n.itemId)).not.toContain(kept.id);
      expect((await call('favorite_remove', { id: kept.id })).text).toContain('Out of MCP scope');
    });

    it('a pin in a database the scope hides is not in the tree', async () => {
      await call('pin_set', { connectionId, dbName: 'shop', collectionName: 'a', pinned: true });
      await call('pin_set', {
        connectionId,
        dbName: 'secretdb',
        collectionName: 'b',
        pinned: true
      });
      await app.caller.mcp.updateSettings({
        scope: { mode: 'selected', connections: [{ connectionId, databases: ['shop'] }] }
      });
      const nodes = (await call('sidebar_tree_get', { section: 'pinned' })).json as Array<{
        itemId: string | null;
      }>;
      expect(nodes.filter((n) => n.itemId)).toHaveLength(1);
    });

    it('profile_create holds a session password and stores none', async () => {
      const profile = toMongoProfileInput({
        name: 'session-pw',
        uri: URI,
        authMethod: 'username-password',
        username: 'u',
        savePassword: false
      } as never) as unknown as { secrets: Record<string, unknown> };
      profile.secrets['password'] = { action: 'set', value: 'pw-session', persist: false };
      const created = await call('profile_create', { profile });
      expect(created.isError).toBe(false);
      expect(hasSessionPassword(created.json.id)).toBe(true);
    });

    it('tab_close refuses a tab with any running operation, a map scan too', async () => {
      const tabId = (
        await call('workspace_open', { connectionId, dbName: 'shop', code: 'db.a.find()' })
      ).json.id;
      app.operationsModel.register('scan-1', () => {}, {
        kind: 'databaseMapScan',
        title: 'Scan shop',
        connectionId,
        tabId
      } as never);
      const refused = await call('tab_close', { tabId });
      expect(refused.json).toMatchObject({ code: 'OPERATION_RUNNING', operationId: 'scan-1' });
      app.operationsModel.stop('scan-1');
    });

    it('favorite_save takes the app’s bounds on the name and the code', async () => {
      const save = (name: string, code: string) =>
        call('favorite_save', { name, connectionId, dbName: 'shop', code });
      expect((await save('ok', '')).isError).toBe(true);
      expect((await save('x'.repeat(201), 'db.a.find()')).isError).toBe(true);
      expect((await save('x'.repeat(200), 'db.a.find()')).isError).toBe(false);
      // `schema` is PostgreSQL's: a MongoDB saved query refuses it.
      const schema = await call('favorite_save', {
        name: 'with schema',
        connectionId,
        dbName: 'shop',
        code: 'db.a.find()',
        schema: 'public'
      });
      expect(schema.isError).toBe(true);
      expect(schema.text).toContain('schema is for PostgreSQL only');
    });

    it('workspace_get gives a tab never edited revision 0', async () => {
      const tabId = (
        await call('workspace_open', { connectionId, dbName: 'shop', code: 'db.a.find()' })
      ).json.id;
      expect((await call('workspace_get')).json.tabs[tabId].codeRevision).toBe(0);
    });

    it('a closed tab is not found by tab_close or workspace_update', async () => {
      const tabId = (
        await call('workspace_open', { connectionId, dbName: 'shop', code: 'db.a.find()' })
      ).json.id;
      expect((await call('tab_close', { tabId })).text).toBe('Tab removed');
      expect((await call('tab_close', { tabId })).text).toBe('Tab not found');
      expect((await call('workspace_update', { tabId, code: 'db.closed.find()' })).text).toBe(
        'Tab not found'
      );
    });
  });
});

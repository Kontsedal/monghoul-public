/**
 * The version of a query tab's stored payload.
 *
 * A new query tab stores `version: 1`. A 1.x row (no version) reads as version 1 and gets the
 * version on its next write, and a field this build does not know stays in the row. A row of
 * another version reads as unavailable with its code, and nothing rewrites it. A row of an unknown
 * kind reads as a JSON viewer of its payload, and keeps its kind.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { MONGO_TAB_VERSION } from '@shared/providers/mongodb/mongoTabPayload';
import { subscribe } from '@sidecar/platform/eventBus';
import { rowToTab } from '@sidecar/workspace/workspaceRowMapping';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

describe('the query tab payload version', () => {
  let app: TestApp;
  let connId: string;

  beforeEach(async () => {
    app = await createTestApp('tab-payload-version');
    connId = seedConnection(app, { name: 'conn', uri: 'mongodb://localhost' });
  });

  afterEach(() => app.cleanup());

  const rowOf = (id: string) =>
    app.sqlite.query('SELECT type, title, data FROM tabs WHERE id = ?').get(id) as {
      type: string;
      title: string;
      data: string;
    };
  const dataOf = (id: string) => JSON.parse(rowOf(id).data) as Record<string, unknown>;
  const setData = (id: string, data: unknown) =>
    app.sqlite.query('UPDATE tabs SET data = ? WHERE id = ?').run(JSON.stringify(data), id);

  const newQueryTab = () =>
    app.caller.tab.addQuery({
      connectionId: connId,
      dbName: 'shop',
      code: 'db.orders.find({})',
      title: 'orders',
      panelId: app.defaultPanelId
    });

  it('stores version 1 on a new query tab', async () => {
    const tab = await newQueryTab();
    expect(dataOf(tab.id)['version']).toBe(MONGO_TAB_VERSION);
  });

  it('reads a 1.x row, and its next write adds the version and keeps an unknown field', async () => {
    const tab = await newQueryTab();
    const { version: _version, ...v1 } = dataOf(tab.id);
    setData(tab.id, { ...v1, futureField: { kept: true } });

    const read = await app.caller.tab.get({ id: tab.id });
    expect(read?.type === 'query' && read.code).toBe('db.orders.find({})');
    expect(read?.type === 'query' && read.payloadUnavailable).toBeFalsy();

    await app.caller.tab.setViewType({ id: tab.id, viewType: 'table' });
    expect(dataOf(tab.id)).toMatchObject({
      version: MONGO_TAB_VERSION,
      viewType: 'table',
      futureField: { kept: true }
    });
  });

  describe('a row of a version this build does not know', () => {
    async function newerTab() {
      const tab = await newQueryTab();
      const newer = { ...dataOf(tab.id), version: 2, provider: { request: 'x' } };
      setData(tab.id, newer);
      return { id: tab.id, stored: rowOf(tab.id).data };
    }

    it('reads as unavailable with its code and no connection', async () => {
      const { id } = await newerTab();
      const read = await app.caller.tab.get({ id });
      expect(read).toMatchObject({
        type: 'query',
        payloadUnavailable: true,
        code: 'db.orders.find({})',
        connectionId: '',
        dbName: ''
      });
    });

    it('keeps the row as the newer build wrote it: no code save, no data write', async () => {
      const { id, stored } = await newerTab();

      expect(await app.caller.tab.setCode({ id, code: 'db.other.find()' })).toEqual({
        status: 'missing'
      });
      await rejection(app.caller.tab.setViewType({ id, viewType: 'table' }));
      expect(rowOf(id).data).toBe(stored);
    });

    it('can still be renamed and closed', async () => {
      const { id, stored } = await newerTab();
      await app.caller.tab.updateTitle({ id, title: 'renamed' });
      expect(rowOf(id)).toMatchObject({ title: 'renamed', data: stored });
      await app.caller.tab.remove({ id });
      expect(rowOf(id).data).toBe(stored);
    });

    it('answers "nothing written" to a run result, and the row stays', async () => {
      const { id, stored } = await newerTab();
      const repository = (
        app.mcpModels.workspaceModel as unknown as {
          repository: { updateTabResult: (id: string, next: () => unknown) => Promise<boolean> };
        }
      ).repository;
      expect(await repository.updateTabResult(id, () => ({ executing: true }))).toBe(false);
      expect(rowOf(id).data).toBe(stored);
    });

    it('clones into a tab of this build with the kept code', async () => {
      const { id } = await newerTab();
      const added: unknown[] = [];
      const stop = subscribe((event) => {
        if (event.type === 'workspace:tab-added')
          added.push((event.payload as { tab: unknown }).tab);
      });
      const clone = await app.caller.tab.clone({ id }).finally(stop);
      // The other windows get a tab of this build too.
      expect(added).toHaveLength(1);
      expect((added[0] as Record<string, unknown>)['payloadUnavailable']).toBeUndefined();
      const read = await app.caller.tab.get({ id: clone.id });
      expect(read).toMatchObject({ type: 'query', code: 'db.orders.find({})' });
      expect(read?.type === 'query' && read.payloadUnavailable).toBeFalsy();
      expect(dataOf(clone.id)['version']).toBe(MONGO_TAB_VERSION);
    });

    it('is not saved as a favorite, nor over one', async () => {
      const tab = await newQueryTab();
      const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Kept' });
      setData(tab.id, { ...dataOf(tab.id), version: 2, code: { moved: true } });

      const add = await rejection(
        app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'X' })
      );
      expect(add.message).toContain('saved by a newer version');
      const sync = await rejection(
        app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id })
      );
      expect(sync.message).toContain('saved by a newer version');
      const all = await app.caller.favoriteQueries.getAll();
      expect(all.map((f) => [f.name, f.code])).toEqual([['Kept', 'db.orders.find({})']]);
    });

    it('keeps the payload as its source when the code is not a string', async () => {
      const tab = await newQueryTab();
      const newer = { version: 2, request: { text: 'db.orders.find({})' } };
      setData(tab.id, newer);
      const read = await app.caller.tab.get({ id: tab.id });
      expect(read?.type === 'query' && JSON.parse(read.code)).toEqual(newer);
    });

    it('names no connection in the shell either', async () => {
      const { id } = await newerTab();
      const shell = await app.caller.workspace.getShell();
      expect(shell.tabMeta[id]).toMatchObject({ type: 'query' });
      expect(shell.tabMeta[id]?.connectionId).toBeUndefined();
    });

    it('reads a stored version that is not the number 1 as unavailable', async () => {
      const tab = await newQueryTab();
      for (const version of [null, '1', 0]) {
        setData(tab.id, { ...dataOf(tab.id), version });
        const read = await app.caller.tab.get({ id: tab.id });
        expect(read?.type === 'query' && read.payloadUnavailable).toBe(true);
      }
    });
  });

  /** The MCP tools on a tab a newer version saved. */
  describe('over MCP', () => {
    async function connect(scoped: boolean) {
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' },
        ...(scoped
          ? {
              scope: { mode: 'selected', connections: [{ connectionId: connId, databases: null }] }
            }
          : {})
      } as never);
      const mcp = await app.connectMCP();
      return async (name: string, args: Record<string, unknown>) => {
        const result = (await mcp.callTool({ name, arguments: args })) as {
          content: Array<{ text?: string }>;
          isError?: boolean;
        };
        return { text: result.content[0]?.text ?? '', isError: result.isError === true };
      };
    }

    it('answers TAB_UNAVAILABLE from the tools that would change it', async () => {
      const tab = await newQueryTab();
      setData(tab.id, { ...dataOf(tab.id), version: 2 });
      const stored = rowOf(tab.id).data;
      const call = await connect(false);
      for (const [name, args] of [
        ['workspace_update', { tabId: tab.id, code: 'db.x.find()' }],
        ['tab_set_split', { tabId: tab.id, editorSplitSize: 40 }],
        ['tab_set_fullscreen', { tabId: tab.id, mode: 'tab' }]
      ] as const) {
        const answer = await call(name, args);
        expect(answer.isError, name).toBe(true);
        expect(answer.text, name).toContain('TAB_UNAVAILABLE');
      }
      expect(rowOf(tab.id).data).toBe(stored);
    });

    it("leaves it out of a restricted scope's tab search, though its target is in scope", async () => {
      const tab = await newQueryTab();
      // The stored code and connection are readable, and the connection is in scope: only the
      // version keeps the row out (a newer payload may move its target).
      setData(tab.id, { ...dataOf(tab.id), version: 2 });
      const open = await connect(false);
      expect((await open('tab_search', { query: 'orders' })).text).toContain(tab.id);
      const scoped = await connect(true);
      const answer = await scoped('tab_search', { query: 'orders' });
      expect(answer.isError).toBe(false);
      expect(answer.text).not.toContain(tab.id);
    });
  });

  /**
   * The table's CHECK refuses an unknown kind, so a row of one reaches this build only from a store
   * a newer build changed. The read is pinned on `rowToTab` with such a row.
   */
  it('reads a row of an unknown kind as a JSON viewer of its payload', () => {
    const tab = rowToTab({
      id: 't-future',
      type: 'future-kind',
      title: 'Future',
      order: 0,
      data: { shape: 'new' },
      favoriteId: null
    } as never);
    expect(tab.type).toBe('json-viewer');
    expect(tab.type === 'json-viewer' && JSON.parse(tab.content)).toEqual({ shape: 'new' });
  });
});

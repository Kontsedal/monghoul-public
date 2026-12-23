import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { subscribe } from '@sidecar/platform/eventBus';
import { deleteConnection } from '@tests/helpers/app/profileRoutes';
import { rejection } from '@tests/helpers/rejection';
import { seedJsonViewerTab } from '@tests/helpers/store/storedTabs';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

describe('favoriteQueries router', () => {
  let app: TestApp;
  let connId: string;

  beforeEach(async () => {
    app = await createTestApp('favorite-queries');
    connId = seedConnection(app, { name: 'fav-conn', uri: 'mongodb://localhost' });
  });

  afterEach(() => app.cleanup());

  /**
   * A query tab's `favoriteId`, narrowed. `Tab` is a union and only `QueryTab` / `MarkdownTab`
   * carry the field, so reading it off the union does not compile.
   */
  async function favoriteIdOf(tabId: string): Promise<string | undefined> {
    const tab = await app.caller.tab.get({ id: tabId });
    return tab?.type === 'query' ? tab.favoriteId : undefined;
  }

  describe('getAll', () => {
    it('returns empty array initially', async () => {
      const result = await app.caller.favoriteQueries.getAll();
      expect(result).toEqual([]);
    });

    it('returns all favorites after adding', async () => {
      await app.caller.favoriteQueries.add({
        name: 'Find Users',
        connectionId: connId,
        dbName: 'mydb',
        code: 'db.users.find()'
      });
      await app.caller.favoriteQueries.add({
        name: 'Count Orders',
        connectionId: connId,
        dbName: 'mydb',
        code: 'db.orders.countDocuments()'
      });

      const result = await app.caller.favoriteQueries.getAll();
      expect(result.length).toBe(2);
    });
  });

  describe('add', () => {
    it('creates a favorite query', async () => {
      const result = await app.caller.favoriteQueries.add({
        name: 'My Query',
        connectionId: connId,
        dbName: 'testdb',
        code: 'db.test.find({})'
      });

      expect(result).toBeDefined();

      const all = await app.caller.favoriteQueries.getAll();
      expect(all.length).toBe(1);
      expect(all[0]!.name).toBe('My Query');
      expect(all[0]!.code).toBe('db.test.find({})');
    });

    it('validates name min length', async () => {
      await rejection(
        app.caller.favoriteQueries.add({
          name: '',
          connectionId: connId,
          dbName: 'db',
          code: 'db.test.find()'
        })
      );
    });

    it('validates code min length', async () => {
      await rejection(
        app.caller.favoriteQueries.add({
          name: 'Valid Name',
          connectionId: connId,
          dbName: 'db',
          code: ''
        })
      );
    });

    it('validates name max length', async () => {
      await rejection(
        app.caller.favoriteQueries.add({
          name: 'x'.repeat(201),
          connectionId: connId,
          dbName: 'db',
          code: 'db.test.find()'
        })
      );
    });

    /**
     * The optional fields are the saved view state, and "absent" is the shape the sidebar's own
     * reads assume. (`FavoriteQuery` has no `description`, so an assertion on it would pass no
     * matter what the row held.)
     */
    it('allows creation without optional fields', async () => {
      const added = await app.caller.favoriteQueries.add({
        name: 'No View State',
        connectionId: connId,
        dbName: 'db',
        code: 'db.test.find()'
      });

      const all = await app.caller.favoriteQueries.getAll();
      const row = all.find((q) => q.id === added.id)!;
      expect(row.name).toBe('No View State');
      expect(row.type).toBe('query');
      expect(row.viewType).toBeUndefined();
      expect(row.pinnedColumns).toBeUndefined();
      expect(row.pageSize).toBeUndefined();
      expect(row.chartConfig).toBeUndefined();
      expect(row.tableConfig).toBeUndefined();
      expect(row.treeConfig).toBeUndefined();
      expect(row.readPreference).toBeUndefined();
      // `add` does not stamp it — only `updateLastUsed` does.
      expect(row.lastUsedAt).toBeUndefined();
    });
  });

  describe('remove', () => {
    it('removes a favorite query', async () => {
      await app.caller.favoriteQueries.add({
        name: 'Remove Me',
        connectionId: connId,
        dbName: 'db',
        code: 'db.test.find()'
      });

      const all = await app.caller.favoriteQueries.getAll();
      await app.caller.favoriteQueries.remove({ id: all[0]!.id });

      const remaining = await app.caller.favoriteQueries.getAll();
      expect(remaining.length).toBe(0);
    });

    /**
     * The link clearing, and the ids it reports back.
     *
     * `tabs.favorite_id` has no foreign key, so a removal that skipped the clear would leave a tab
     * pointing at a row that is gone: the toolbar would keep the tab marked as favorited and its
     * "update favorite" action would write to a dead id. The MCP `favorite_remove` tool clears too
     * (see `tests/integration/mcp/`).
     *
     * The RETURNED ids are the renderer's whole reason for not refetching every cached tab body:
     * `favoriteId` is a body field the workspace shell's `tabMeta` does not carry, so being told
     * which rows changed is the only alternative to guessing.
     */
    it('clears the link off every tab that pointed at the favourite, and names them', async () => {
      const linked = await app.caller.tab.addQuery({
        connectionId: connId,
        dbName: 'db',
        code: 'db.collection("t").find()',
        title: 'linked',
        panelId: app.defaultPanelId
      });
      const untouched = await app.caller.tab.addQuery({
        connectionId: connId,
        dbName: 'db',
        code: 'db.collection("t").find()',
        title: 'untouched',
        panelId: app.defaultPanelId
      });
      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: linked.id,
        name: 'Linked'
      });
      // Assert the VALUE, not the key's presence: these suites use tRPC's direct caller, so a
      // property holding `undefined` is still PRESENT on the object.
      expect(await favoriteIdOf(linked.id)).toBe(favorite.id);

      const result = await app.caller.favoriteQueries.remove({ id: favorite.id });

      expect(result.tabIds).toEqual([linked.id]);
      expect(await favoriteIdOf(linked.id)).toBeUndefined();
      expect(await favoriteIdOf(untouched.id)).toBeUndefined();
    });

    it('reports an empty list when the favourite had no linked tab', async () => {
      // The common case, and the one the renderer must not read as "the sidecar did not say":
      // an empty list means refetch nothing, `undefined` means refetch everything.
      const favorite = await app.caller.favoriteQueries.add({
        name: 'Unlinked',
        connectionId: connId,
        dbName: 'db',
        code: 'db.collection("t").find()'
      });

      const result = await app.caller.favoriteQueries.remove({ id: favorite.id });

      expect(result.tabIds).toEqual([]);
    });
  });

  describe('update', () => {
    it('updates name', async () => {
      await app.caller.favoriteQueries.add({
        name: 'Original',
        connectionId: connId,
        dbName: 'db',
        code: 'db.test.find()'
      });

      const all = await app.caller.favoriteQueries.getAll();
      await app.caller.favoriteQueries.update({
        id: all[0]!.id,
        name: 'Updated Name'
      });

      const updated = await app.caller.favoriteQueries.getAll();
      expect(updated[0]!.name).toBe('Updated Name');
    });

    it('updates code', async () => {
      await app.caller.favoriteQueries.add({
        name: 'Code Update',
        connectionId: connId,
        dbName: 'db',
        code: 'db.old.find()'
      });

      const all = await app.caller.favoriteQueries.getAll();
      await app.caller.favoriteQueries.update({
        id: all[0]!.id,
        code: 'db.new.find()'
      });

      const updated = await app.caller.favoriteQueries.getAll();
      expect(updated[0]!.code).toBe('db.new.find()');
    });
  });

  describe('updateLastUsed', () => {
    /**
     * The advance is the whole point. `before` is `undefined` for a freshly-added favourite (only
     * `updateLastUsed` stamps the column), and `getAll` maps the column to an ISO **string**, so
     * two calls, with the delay between them, put a real comparison on both halves.
     */
    it('updates the lastUsedAt timestamp', async () => {
      const added = await app.caller.favoriteQueries.add({
        name: 'Last Used',
        connectionId: connId,
        dbName: 'db',
        code: 'db.test.find()'
      });

      const read = async () =>
        (await app.caller.favoriteQueries.getAll()).find((q) => q.id === added.id)!;

      expect((await read()).lastUsedAt).toBeUndefined();

      await app.caller.favoriteQueries.updateLastUsed({ id: added.id });
      const first = (await read()).lastUsedAt;
      expect(typeof first).toBe('string');
      expect(Number.isNaN(Date.parse(first!))).toBe(false);

      // The column has second-or-better resolution, so the gap has to be big enough to see.
      await new Promise((r) => setTimeout(r, 1100));

      await app.caller.favoriteQueries.updateLastUsed({ id: added.id });
      const second = (await read()).lastUsedAt;
      expect(Date.parse(second!)).toBeGreaterThan(Date.parse(first!));
    });
  });

  /**
   * A second window (and a detached one) learns about a favourite through the event bus and
   * nothing else. `remove` and `syncFromTab` broadcast; `add`, `addFromTab`, `update`,
   * `reorder` and `moveToFolder` did NOT — so a rename, a reorder or a new favourite was
   * invisible everywhere but the window that made it, until something unrelated invalidated
   * the list. The in-app path looked fine only because each writer refreshed its own window by
   * hand (fixed 2026-08-19).
   */
  describe('every write tells the other windows', () => {
    /** Collect the events a block of work broadcasts. */
    async function eventsDuring(work: () => Promise<unknown>): Promise<string[]> {
      const seen: string[] = [];
      const stop = subscribe((event) => {
        seen.push(event.type);
      });
      try {
        await work();
      } finally {
        stop();
      }
      return seen;
    }

    const newFavorite = () =>
      app.caller.favoriteQueries.add({
        name: 'Find Users',
        connectionId: connId,
        dbName: 'mydb',
        code: 'db.collection("users").find()'
      });

    it('broadcasts when a favourite is added', async () => {
      const events = await eventsDuring(newFavorite);

      // `:added` rather than `:invalidate`.
      expect(events).toContain('favoriteQueries:added');
    });

    it('broadcasts when one is renamed', async () => {
      const favorite = await newFavorite();

      const events = await eventsDuring(() =>
        app.caller.favoriteQueries.update({ id: favorite.id, name: 'Renamed' })
      );

      expect(events).toContain('favoriteQueries:invalidate');
      expect((await app.caller.favoriteQueries.getAll())[0]!.name).toBe('Renamed');
    });

    it('still broadcasts on remove, which always did', async () => {
      const favorite = await newFavorite();

      const events = await eventsDuring(() =>
        app.caller.favoriteQueries.remove({ id: favorite.id })
      );

      expect(events).toContain('favoriteQueries:removed');
    });
  });

  /**
   * The two procedures that read a TAB and write a favourite from it — `addFromTab` and
   * `syncFromTab`. Neither had a case, and between them they carry the per-tab-type branching
   * that decides which fields are captured.
   *
   * The failure they guard against is a favourite that reopens as a different tab than the one
   * it was saved from: a query favourite missing its view type opens on the default view, and one
   * missing its connection cannot run at all. Since a favourite is what a user keeps, that loss
   * is discovered long after the save.
   */
  describe('addFromTab', () => {
    it('captures the whole query tab, not just its code', async () => {
      const tab = await app.caller.tab.addQuery({
        connectionId: connId,
        dbName: 'shop',
        code: 'db.orders.find()',
        title: 'Orders',
        panelId: app.defaultPanelId,
        viewType: 'tree',
        readPreference: 'secondary'
      } as never);

      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: tab.id,
        name: 'Saved orders'
      });

      expect(favorite).toMatchObject({
        type: 'query',
        name: 'Saved orders',
        connectionId: connId,
        dbName: 'shop',
        code: 'db.orders.find()',
        viewType: 'tree',
        readPreference: 'secondary'
      });
    });

    it('saves a markdown note as a markdown favourite, keyed on its content', async () => {
      // Markdown tabs ship the same favourite button a query tab does
      // (`useMarkdownViewerController.ts`), so the note's body is what has to be captured — there
      // is no connection or database to record.
      const tab = await app.caller.tab.addMarkdown({
        content: '# Runbook\n- step one',
        title: 'Runbook',
        panelId: app.defaultPanelId
      });

      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: tab.id,
        name: 'Runbook'
      });

      expect(favorite).toMatchObject({ type: 'markdown', code: '# Runbook\n- step one' });
      expect(favorite.connectionId).toBeFalsy();
    });

    it('refuses a tab type that cannot be a favourite, naming the type', async () => {
      const tab = await seedJsonViewerTab(app, { content: '{"a":1}', title: 'JSON' });

      const error = await rejection(
        app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'nope' })
      );
      expect(error.message).toContain('json-viewer');
    });

    it('refuses a tab that is not there', async () => {
      const error = await rejection(
        app.caller.favoriteQueries.addFromTab({
          tabId: '11111111-1111-4111-8111-111111111111',
          name: 'ghost'
        })
      );
      expect(error.message).toContain('Tab not found');
    });

    it('tells the other windows about it', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'x',
        title: 't',
        panelId: app.defaultPanelId
      });
      // Not a bare invalidate: the event carries the new favourite, so another window can add
      // the row without a refetch.
      const events: { type: string; payload?: unknown }[] = [];
      const unsubscribe = subscribe((event) => events.push(event));
      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: tab.id,
        name: 'note'
      });
      unsubscribe();

      const added = events.find((event) => event.type === 'favoriteQueries:added');
      expect(added?.payload).toMatchObject({ id: favorite.id, name: 'note', code: 'x' });
    });
  });

  describe('syncFromTab', () => {
    it('writes the query tab’s current state back over the favourite', async () => {
      const tab = await app.caller.tab.addQuery({
        connectionId: connId,
        dbName: 'shop',
        code: 'db.orders.find()',
        title: 'Orders',
        panelId: app.defaultPanelId
      } as never);
      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: tab.id,
        name: 'Saved'
      });

      await app.caller.tab.setCode({ id: tab.id, code: 'db.orders.find({ paid: true })' });
      await app.caller.tab.setViewType({ id: tab.id, viewType: 'table' } as never);
      await app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id });

      const [stored] = await app.caller.favoriteQueries.getAll();
      expect(stored).toMatchObject({
        code: 'db.orders.find({ paid: true })',
        viewType: 'table',
        // The NAME is not part of a sync — renaming is its own action.
        name: 'Saved'
      });
    });

    it('syncs a markdown note’s body', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'first',
        title: 'Note',
        panelId: app.defaultPanelId
      });
      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: tab.id,
        name: 'Note'
      });

      await app.caller.tab.setContent({ id: tab.id, content: 'second' });
      await app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id });

      expect((await app.caller.favoriteQueries.getAll())[0]?.code).toBe('second');
    });

    it('refuses a tab type it cannot read, and one that is gone', async () => {
      const viewer = await seedJsonViewerTab(app, { content: '{}', title: 'JSON' });
      const favorite = await app.caller.favoriteQueries.add({
        name: 'Existing',
        code: 'db.x.find()',
        connectionId: connId,
        dbName: 'shop'
      } as never);

      const wrongType = await rejection(
        app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: viewer.id })
      );
      expect(wrongType.message).toContain('json-viewer');

      const missing = await rejection(
        app.caller.favoriteQueries.syncFromTab({
          favoriteId: favorite.id,
          tabId: '22222222-2222-4222-8222-222222222222'
        })
      );
      expect(missing.message).toContain('Tab not found');
    });

    it('tells the other windows about it', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: 'x',
        title: 't',
        panelId: app.defaultPanelId
      });
      const favorite = await app.caller.favoriteQueries.addFromTab({
        tabId: tab.id,
        name: 'note'
      });
      const events: string[] = [];
      const unsubscribe = subscribe((event) => events.push(event.type));
      await app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id });
      unsubscribe();
      expect(events).toContain('favoriteQueries:invalidate');
    });
  });

  /** Favorites survive a profile delete. */
  describe('a deleted connection', () => {
    const providerOf = (id: string) =>
      (
        app.sqlite.query('SELECT provider_id FROM favorite_queries WHERE id = ?').get(id) as {
          provider_id: string | null;
        }
      ).provider_id;

    it('deleting a connection keeps its query favorites, with no connection', async () => {
      const kept = await app.caller.favoriteQueries.add({
        name: 'Kept',
        connectionId: connId,
        dbName: 'shop',
        code: 'db.orders.find()'
      });
      const tab = await app.caller.tab.addMarkdown({
        content: '# notes',
        title: 'notes',
        panelId: app.defaultPanelId
      });
      const note = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Notes' });

      await deleteConnection(app.caller, { id: connId });

      const all = await app.caller.favoriteQueries.getAll();
      expect(all.map((f) => [f.id, f.type, f.connectionId, f.dbName, f.code])).toEqual([
        [kept.id, 'query', undefined, 'shop', 'db.orders.find()'],
        [note.id, 'markdown', undefined, undefined, '# notes']
      ]);
      expect(providerOf(kept.id)).toBe('mongodb');
    });

    it('a new query favorite stores provider_id mongodb, a markdown one none', async () => {
      const query = await app.caller.favoriteQueries.add({
        name: 'Query',
        connectionId: connId,
        dbName: 'shop',
        code: 'db.orders.find()'
      });
      const loose = await app.caller.favoriteQueries.add({ name: 'Loose', code: 'db.x.find()' });
      const tab = await app.caller.tab.addMarkdown({
        content: '# n',
        title: 'n',
        panelId: app.defaultPanelId
      });
      const note = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Note' });

      expect([providerOf(query.id), providerOf(loose.id), providerOf(note.id)]).toEqual([
        'mongodb',
        'mongodb',
        null
      ]);
    });
  });

  /**
   * The view columns decode one by one: a bad value reads as unset, and the list still loads with
   * every row.
   */
  describe('view settings of the wrong shape', () => {
    it('read as unset, field by field, and the list still loads', async () => {
      const add = (name: string) =>
        app.caller.favoriteQueries.add({
          name,
          connectionId: connId,
          dbName: 'shop',
          code: 'db.orders.find()',
          viewType: 'table',
          pinnedColumns: ['a'],
          tableConfig: { sortColumn: 'a', sortDirection: 'desc' },
          treeConfig: { keyColWidth: 180 },
          chartConfig: { chartType: 'bar', xAxisField: 'a', aggregation: 'count' },
          readPreference: 'secondary',
          pageSize: 50
        } as never);
      const bad = await add('Bad');
      const good = await add('Good');
      app.sqlite
        .query(
          `UPDATE favorite_queries SET view_type = 'tabel', pinned_columns = '[1,2]',
             table_config = 'not json', chart_config = '"text"', page_size = -1,
             read_preference = 'nearestish' WHERE id = ?`
        )
        .run(bad.id);

      const all = await app.caller.favoriteQueries.getAll();
      const byId = new Map(all.map((f) => [f.id, f]));
      const read = byId.get(bad.id)!;
      expect([
        read.viewType,
        read.pinnedColumns,
        read.tableConfig,
        read.chartConfig,
        read.pageSize,
        read.readPreference
      ]).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
      expect(read.code).toBe('db.orders.find()');
      // Every view column of a good row survives the decode.
      expect(byId.get(good.id)).toMatchObject({
        viewType: 'table',
        pinnedColumns: ['a'],
        tableConfig: { sortColumn: 'a', sortDirection: 'desc' },
        treeConfig: { keyColWidth: 180 },
        chartConfig: { chartType: 'bar', xAxisField: 'a', aggregation: 'count' },
        readPreference: 'secondary',
        pageSize: 50
      });
    });
  });

  /**
   * A saved query of a deleted connection reads with the connection's name, and `assignConnection`
   * gives it a connection again.
   */
  describe('assignConnection', () => {
    async function orphan(): Promise<string> {
      const kept = await app.caller.favoriteQueries.add({
        name: 'Kept',
        connectionId: connId,
        dbName: 'shop',
        code: 'db.orders.find()'
      });
      await deleteConnection(app.caller, { id: connId });
      return kept.id;
    }

    it('reads the provider and the name of the connection the query lost', async () => {
      const id = await orphan();
      const [favorite] = await app.caller.favoriteQueries.getAll();
      expect(favorite).toMatchObject({
        id,
        providerId: 'mongodb',
        formerConnectionName: 'fav-conn'
      });
      expect(favorite!.connectionId).toBeUndefined();
    });

    it('assigns a connection and a database, clears the former name and tells the windows', async () => {
      const id = await orphan();
      const other = seedConnection(app, { name: 'other', uri: 'mongodb://localhost' });
      const seen: string[] = [];
      const stop = subscribe((event) => {
        seen.push(event.type);
      });
      try {
        await app.caller.favoriteQueries.assignConnection({
          id,
          connectionId: other,
          dbName: 'sales'
        });
      } finally {
        stop();
      }

      const [favorite] = await app.caller.favoriteQueries.getAll();
      expect(favorite).toMatchObject({ connectionId: other, dbName: 'sales' });
      expect(favorite!.formerConnectionName).toBeUndefined();
      expect(seen).toContain('favoriteQueries:invalidate');
    });

    it('refuses a connection that does not exist, and changes nothing', async () => {
      const id = await orphan();
      const error = await rejection(
        app.caller.favoriteQueries.assignConnection({ id, connectionId: 'gone', dbName: 'shop' })
      );
      expect(error.message).toContain('Connection gone not found');
      expect((await app.caller.favoriteQueries.getAll())[0]!.formerConnectionName).toBe('fav-conn');
    });

    it('refuses a connection of another provider', async () => {
      const id = await orphan();
      const other = seedConnection(app, { name: 'pg', uri: 'mongodb://localhost' });
      app.sqlite.query("UPDATE connections SET provider_id = 'postgresql' WHERE id = ?").run(other);
      const error = await rejection(
        app.caller.favoriteQueries.assignConnection({ id, connectionId: other, dbName: 'shop' })
      );
      expect(error.message).toContain('its own database type');
      // Refused before any write.
      const [after] = await app.caller.favoriteQueries.getAll();
      expect(after).toMatchObject({ id, formerConnectionName: 'fav-conn' });
      expect(after!.connectionId).toBeUndefined();
    });

    it('refuses a markdown note and an unknown ID', async () => {
      const tab = await app.caller.tab.addMarkdown({
        content: '# n',
        title: 'n',
        panelId: app.defaultPanelId
      });
      const note = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Note' });
      for (const id of [note.id, 'missing']) {
        const error = await rejection(
          app.caller.favoriteQueries.assignConnection({ id, connectionId: connId, dbName: 'shop' })
        );
        expect(error.message).toContain('Saved query not found');
      }
    });
  });
});

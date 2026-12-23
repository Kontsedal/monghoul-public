/**
 * What a corrupt JSON column does to the sidecar.
 *
 * Drizzle's `text(name, { mode: 'json' })` maps a row with a bare `JSON.parse(value)`, which runs
 * while the driver row is turned into an object, before any repository, Zod schema or normalizer
 * sees it. So text that is not valid JSON throws out of the QUERY, and a query that decodes one
 * can sit on the boot path: `MCPSettingsManager.init()` awaits `MCPSettingsRepository.get()`
 * during `initializeModels()`. One hand-edited column would take the whole app down with a parse
 * error that does not name the column.
 *
 * `jsonColumn(...)` (`platform/storage/jsonColumn.ts`) reads an unparseable value as `null`
 * instead. Nothing the app WRITES can produce invalid JSON, so this only fires on a hand-edited
 * database, a truncated write or a bad restore. In those cases "the app will not start" is the
 * wrong answer.
 *
 * The last case is the load-bearing one: it fails if a NEW json column is added with drizzle's
 * spelling, which is the only way this fix regresses.
 */
import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import type { LayoutNode, Workspace } from '@shared/types';
import { MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import * as schema from '@sidecar/platform/storage/schema';
import { MongoCatalogRepository } from '@sidecar/providers/mongodb/catalog/mongoCatalogRepository';
import { ThemesRepository } from '@sidecar/themes/themesRepository';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { testSecretsProvider } from '@tests/helpers/secrets';
import { eq, getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';

const { db, sqlite, path } = createTestDatabase('json-column-corruption');
const mcpSettings = new MCPSettingsRepository(
  db,
  testSecretsProvider('keychain', 'device-under-test')
);
const workspace = new WorkspaceRepository(db);
const themes = new ThemesRepository(db);
// A device id is only reached by the credential-encryption path, which none of these cases takes.

const PANEL_ID = 'panel-1';
const EMPTY_LAYOUT: LayoutNode = {
  type: 'split',
  direction: 'horizontal',
  children: [],
  sizes: []
};

/** The union is `MainWindow | DetachedWindow` and only the first half carries a layout. */
const mainLayout = (windows: Workspace['windows']): LayoutNode | undefined =>
  windows.find((w) => w.type === 'main')?.layout;

beforeEach(() => {
  sqlite.exec('DELETE FROM mcp_settings');
  sqlite.exec('DELETE FROM detached_windows');
  sqlite.exec('DELETE FROM tabs');
  sqlite.exec('DELETE FROM panels');
  sqlite.exec('DELETE FROM workspace');
  sqlite.exec('DELETE FROM themes');
  sqlite.exec('DELETE FROM connections');

  const now = Date.now();
  sqlite.exec(
    `INSERT INTO panels (id, active_tab_id, created_at, updated_at) VALUES ('${PANEL_ID}', NULL, ${now}, ${now})`
  );
  sqlite.exec(
    `INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
     VALUES (1, '{"type":"panel","panelId":"${PANEL_ID}"}', '${PANEL_ID}', ${now}, ${now})`
  );
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('a json column whose text does not parse', () => {
  it('reads as null instead of throwing out of the query', async () => {
    await mcpSettings.save({ token: 'tok' });
    sqlite.exec("UPDATE mcp_settings SET scope = 'not json at all' WHERE id = 1");

    const row = await db.query.mcpSettings.findFirst({ where: eq(schema.mcpSettings.id, 1) });

    expect(row?.scope).toBeNull();
  });

  /**
   * The boot-path case. The schemas only ever see values that already parsed, so the column type
   * has to catch this: the throw would happen a layer below them.
   */
  it('leaves MCP settings readable, with every access column at its strictest', async () => {
    await mcpSettings.save({ token: 'tok', reviewModeEnabled: false });
    sqlite.exec(
      "UPDATE mcp_settings SET scope = '{oops', tool_policy = 'x', blocked_categories = '[', blocked_tools = '}' WHERE id = 1"
    );

    const corrupt = await mcpSettings.get();

    expect(corrupt.token).toBe('tok');
    // Each of these is a permission, and a permission that cannot be read may not open. The scope
    // denies, the block lists block everything, and the policy asks for every change.
    expect(corrupt.scope).toEqual({ mode: 'selected', connections: [] });
    expect(corrupt.blockedTools).toContain('query_execute');
    expect(corrupt.blockedCategories).toContain('pinned');
    expect(corrupt.toolPolicy).toEqual({ workspace: 'ask', appDelete: 'ask', database: 'ask' });
    expect(corrupt.unreadable).toEqual(['blockedCategories', 'blockedTools', 'toolPolicy']);
  });

  /**
   * `workspace.layout` and `detached_windows.bounds` are NOT NULL, so `null` is not a value their
   * consumers can use. `workspaceRepository`'s two decoders re-derive a usable default rather
   * than moving the crash one dereference along.
   */
  it('leaves the workspace loadable, with a repaired layout', async () => {
    sqlite.exec("UPDATE workspace SET layout = 'truncated{' WHERE id = 1");

    const loaded = await workspace.get();

    expect(loaded.windows[0]).toEqual({ id: 'main', type: 'main', layout: EMPTY_LAYOUT });
  });

  it('repairs the layout for the shell read too', async () => {
    sqlite.exec("UPDATE workspace SET layout = 'truncated{' WHERE id = 1");

    const shell = await workspace.getShell();

    expect(mainLayout(shell.windows)).toEqual(EMPTY_LAYOUT);
  });

  it('repairs detached-window bounds to the default placement', async () => {
    const now = Date.now();
    sqlite.exec(
      `INSERT INTO tabs (id, type, title, "order", panel_id, data, created_at, updated_at)
       VALUES ('tab-1', 'query', 'T', 0, NULL, '{}', ${now}, ${now})`
    );
    sqlite.exec(
      `INSERT INTO detached_windows (id, tab_id, bounds, created_at, updated_at)
       VALUES ('win-1', 'tab-1', 'nope', ${now}, ${now})`
    );

    const detached = (await workspace.get()).windows.find((w) => w.id === 'win-1');

    expect(detached).toEqual({
      id: 'win-1',
      type: 'detached',
      tabId: 'tab-1',
      bounds: { x: 100, y: 100, width: 800, height: 600 }
    });
  });

  /** A layout that parses but is not a `LayoutNode` is repaired by the same decoder. */
  it('repairs a layout that parses into the wrong shape', async () => {
    sqlite.exec(`UPDATE workspace SET layout = '{"type":"panel"}' WHERE id = 1`);

    expect(mainLayout((await workspace.get()).windows)).toEqual(EMPTY_LAYOUT);
  });
});

/**
 * The other two NOT NULL json columns. Neither is on the boot path and both answer `null` in a
 * way their consumer cannot use, so each states its own fallback. The two answers differ,
 * because what the row IS differs.
 */
describe('the NOT NULL columns off the boot path', () => {
  it('keeps a theme whose config is unreadable, on the built-in palette', async () => {
    const now = Date.now();
    sqlite.exec(
      `INSERT INTO themes (id, name, config, is_built_in, created_at, updated_at)
       VALUES ('t-custom', 'Mine', 'not json', 0, ${now}, ${now})`
    );

    // `{}`, not a dropped row. It already means "overrides nothing" to `theme/context.tsx`, so the
    // theme keeps its name and its place in the list and can be edited and saved back over the
    // damaged value. Dropping it would make a user's custom theme silently disappear.
    expect(await themes.getAll()).toEqual([
      expect.objectContaining({ id: 't-custom', name: 'Mine', config: {} })
    ]);
    expect(await themes.getById('t-custom')).toEqual(
      expect.objectContaining({ id: 't-custom', config: {} })
    );
  });

  it('drops a cached index whose key spec is unreadable', async () => {
    const now = Date.now();
    sqlite.exec(
      `INSERT INTO connections (id, name, uri, sort_order, created_at, updated_at)
       VALUES ('c1', 'Local', 'mongodb://localhost', 0, ${now}, ${now})`
    );
    sqlite.exec(
      `INSERT INTO databases (id, connection_id, name, created_at, updated_at)
       VALUES ('d1', 'c1', 'shop', ${now}, ${now})`
    );
    sqlite.exec(
      `INSERT INTO collections (id, database_id, name, type, created_at, updated_at)
       VALUES ('col1', 'd1', 'orders', 'collection', ${now}, ${now})`
    );
    sqlite.exec(
      `INSERT INTO indexes (id, collection_id, name, keys, created_at, updated_at)
       VALUES ('i1', 'col1', '_id_', '{"_id":1}', ${now}, ${now}),
              ('i2', 'col1', 'broken', 'not json', ${now}, ${now})`
    );

    // Dropped, not shown with a null key: this whole table is a cache `syncIndexes` replaces
    // wholesale, so the row comes back correct on the next refresh, and an index rendered with no
    // fields says less than nothing.
    expect(await new MongoCatalogRepository(db).getIndexes('c1', 'shop', 'orders')).toEqual([
      expect.objectContaining({ name: '_id_', key: { _id: 1 } })
    ]);
  });
});

describe('writes are byte-identical to the drizzle spelling this replaced', () => {
  it('stringifies a value and stores SQL NULL for null', async () => {
    await mcpSettings.save({ token: 'tok', scope: { mode: 'all', connections: [] } });

    const stored = sqlite.query('SELECT scope FROM mcp_settings WHERE id = 1').get() as {
      scope: string;
    };

    expect(stored.scope).toBe('{"mode":"all","connections":[]}');
  });

  it('stores SQL NULL for null rather than the string "null"', async () => {
    const now = new Date();
    await db.insert(schema.tabs).values({
      id: 'tab-null-data',
      type: 'query',
      title: 'T',
      order: 0,
      data: null,
      createdAt: now,
      updatedAt: now
    });

    // `null` never reaches either mapper (drizzle passes it through), so a nullable json column
    // still holds SQL NULL, which is what every `?? default` downstream is written against.
    const stored = sqlite
      .query("SELECT data, typeof(data) AS t FROM tabs WHERE id = 'tab-null-data'")
      .get() as { data: string | null; t: string };

    expect(stored.t).toBe('null');
    expect(stored.data).toBeNull();
  });

  it('round-trips a value unchanged', async () => {
    const scope = {
      mode: 'selected' as const,
      connections: [{ connectionId: 'c1', databases: ['a', 'b'] }]
    };
    await mcpSettings.save({ token: 'tok', scope });

    expect((await mcpSettings.get()).scope).toEqual(scope);
  });
});

describe('the schema definition', () => {
  /**
   * The regression guard. Every json column has to go through `jsonColumn(...)`; a new one added
   * with drizzle's `text(name, { mode: 'json' })` brings the boot crash back for that column
   * alone, which is not something any other test here would notice.
   */
  it('declares no column with drizzle own json mode', () => {
    // Read off the tables themselves: `schema.ts` holds them and re-exports the second file's.
    const tables = Object.values(schema).filter((value) => is(value, SQLiteTable));
    const jsonMode = tables.flatMap((table) =>
      Object.values(getTableColumns(table))
        .filter((column) => column.columnType === 'SQLiteTextJson')
        .map((column) => `${getTableName(table)}.${column.name}`)
    );
    expect(tables.length).toBeGreaterThan(10);
    expect(jsonMode).toEqual([]);
  });
});

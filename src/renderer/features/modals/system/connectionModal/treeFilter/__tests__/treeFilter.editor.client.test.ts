import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createTreeFilterEditor } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.editor';
import {
  TREE_FILTER_ENGINES,
  type TreeFilterRow,
  treeFilterRows
} from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.rows';
import type { TreeFilterSource } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.sources';
import { TREE_FILTER_NAMES_MAX, type TreeFilter } from '@shared/tree/treeChildFilters';
import { describe, expect, it, vi } from 'vitest';

/**
 * The connection form's tree select: its rows, its listings, and the changes its checkboxes, its
 * mode control, Show All, Hide All and Add a Name make (`@shared/tree/treeChildFilters`).
 */

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** A server with two databases, `shop` holding three collections. */
const SERVER: Record<string, string[]> = {
  '[]': ['shop', 'admin'],
  '["shop"]': ['orders', 'logs', 'users']
};

function mount(options: {
  filter?: TreeFilter;
  online?: boolean;
  cached?: Record<string, string[]>;
  connectionId?: string | undefined;
}) {
  const filter = signal<TreeFilter>(options.filter ?? {});
  const cached = options.cached ?? SERVER;
  const source: TreeFilterSource = {
    read: vi.fn(async (path) => cached[JSON.stringify(path)]),
    list: vi.fn(async (path) => SERVER[JSON.stringify(path)] ?? [])
  };
  const connectionId = 'connectionId' in options ? options.connectionId : 'm1';
  const def = defineController((ctx) =>
    createTreeFilterEditor(ctx, {
      engine: TREE_FILTER_ENGINES.mongodb,
      connectionId,
      filter,
      setFilter: (next) => filter.set(next),
      source: connectionId ? source : undefined
    })
  );
  const deps = {
    trpc: {
      connectionTree: {
        getConnectionStatuses: {
          query: async () => ({ m1: options.online ? 'online' : 'offline' })
        }
      }
    }
  };
  const c = createTestController(def, { deps: deps as never, props: undefined as never });
  return { c, filter, source };
}

const names = (rows: readonly TreeFilterRow[]) =>
  rows.map((row) =>
    row.note ? `note:${row.note.text}` : `${row.name}${row.checked ? '' : ' (off)'}`
  );

describe('the tree select editor', () => {
  it('lists the databases from the cache, each checked when the tree shows it', async () => {
    const { c } = mount({ filter: { dbFilterMode: 'ignore', filteredDatabases: ['admin'] } });
    await flush();
    expect(names(c.api.rows.value)).toEqual(['shop', 'admin (off)']);
    c.dispose();
  });

  it('a checkbox hides and shows a database and a collection, and the count follows', async () => {
    const { c, filter } = mount({});
    await flush();
    c.api.toggleOpen(['shop']);
    await flush();
    c.api.toggle(['shop'], 'logs');
    expect(filter.peek().childFilters).toEqual([
      { path: ['shop'], mode: 'ignore', names: ['logs'] }
    ]);
    const shop = c.api.rows.value[0]!;
    expect(shop.hiddenCount).toBe(1);
    expect(names(shop.children ?? [])).toEqual(['orders', 'logs (off)', 'users']);
    c.api.toggle([], 'shop');
    expect(filter.peek().filteredDatabases).toEqual(['shop']);
    // The database's own rule stays: its checkbox is its own, not a sum of its children.
    expect(filter.peek().childFilters).toEqual([
      { path: ['shop'], mode: 'ignore', names: ['logs'] }
    ]);
    c.dispose();
  });

  it('a mode change keeps the checked set', async () => {
    const { c, filter } = mount({});
    await flush();
    c.api.toggleOpen(['shop']);
    await flush();
    c.api.toggle(['shop'], 'logs');
    c.api.setMode(['shop'], 'allow');
    expect(filter.peek().childFilters).toEqual([
      { path: ['shop'], mode: 'allow', names: ['orders', 'users'] }
    ]);
    expect(names(c.api.rows.value[0]!.children ?? [])).toEqual(['orders', 'logs (off)', 'users']);
    c.dispose();
  });

  it('a name typed in shows as a row marked not on the server, which Remove takes away', async () => {
    const { c, filter } = mount({});
    await flush();
    expect(c.api.add([], '  archive ')).toBe(true);
    const archive = c.api.rows.value.find((row) => row.name === 'archive')!;
    expect(archive).toMatchObject({ stale: true, checked: false });
    c.api.remove([], 'archive');
    expect(filter.peek().filteredDatabases).toEqual([]);
    expect(c.api.add([], '   ')).toBe(false);
    c.dispose();
  });

  it('Show All and Hide All change one container', async () => {
    const { c, filter } = mount({});
    await flush();
    c.api.toggleOpen(['shop']);
    await flush();
    c.api.hideAll(['shop']);
    expect(filter.peek().childFilters?.[0]?.names).toEqual(['orders', 'logs', 'users']);
    c.api.showAll(['shop']);
    expect(filter.peek().childFilters).toEqual([]);
    c.dispose();
  });

  it('a change over the bound writes nothing and says why', async () => {
    const full = Array.from({ length: TREE_FILTER_NAMES_MAX }, (_, i) => `n${i}`);
    const { c, filter } = mount({ filter: { filteredDatabases: full } });
    await flush();
    c.api.add([], 'one more');
    expect(filter.peek().filteredDatabases).toHaveLength(TREE_FILTER_NAMES_MAX);
    expect(c.api.limitError.value).toContain('at most 1000 names');
    c.dispose();
  });

  it('a collection the every-database rule hides is off with its reason, and its checkbox does nothing', async () => {
    const { c, filter } = mount({ filter: { filteredCollections: ['users'] } });
    await flush();
    c.api.toggleOpen(['shop']);
    await flush();
    const users = c.api.rows.value[0]!.children!.find((row) => row.name === 'users')!;
    expect(users).toMatchObject({ checked: false, everyDatabase: true });
    c.api.toggle(['shop'], 'orders');
    // The every-database rule is the form's own field: a checkbox keeps it.
    expect(filter.peek().filteredCollections).toEqual(['users']);
    c.dispose();
  });

  it('an unlisted container lists on the server only while the connection is open', async () => {
    const offline = mount({ cached: { '[]': ['shop'] }, online: false });
    await flush();
    offline.c.api.toggleOpen(['shop']);
    await flush();
    expect(offline.source.list).not.toHaveBeenCalled();
    expect(names(offline.c.api.rows.value[0]!.children ?? [])).toEqual([
      'note:The collections show here after a connect.'
    ]);
    offline.c.dispose();

    const online = mount({ cached: { '[]': ['shop'] }, online: true });
    await flush();
    online.c.api.toggleOpen(['shop']);
    await flush();
    expect(online.source.list).toHaveBeenCalledWith(['shop'], expect.anything());
    expect(names(online.c.api.rows.value[0]!.children ?? [])).toEqual(['orders', 'logs', 'users']);
    online.c.dispose();
  });

  it('a new connection has no listing and says how to add names now', async () => {
    const { c } = mount({ connectionId: undefined });
    await flush();
    expect(names(c.api.rows.value)).toEqual([
      'note:The databases show here after the connection is saved and connected. Type a name below to hide or show it now.'
    ]);
    c.dispose();
  });
});

describe('treeFilterRows', () => {
  it('pages a long list and finds rows by the search term', () => {
    const many = Array.from({ length: 150 }, (_, i) => `c${String(i).padStart(3, '0')}`);
    const input = {
      engine: TREE_FILTER_ENGINES.mongodb,
      filter: {},
      listingOf: (path: readonly string[]) =>
        path.length === 0 ? { names: ['shop'] } : { names: many },
      canLoad: false,
      expanded: new Set(['["shop"]']),
      limits: new Map<string, number>(),
      term: ''
    };
    const children = treeFilterRows(input)[0]!.children!;
    expect(children).toHaveLength(101);
    expect(children.at(-1)?.note).toEqual({ text: '50 more', tone: 'quiet', action: 'more' });
    const found = treeFilterRows({ ...input, expanded: new Set(), term: 'c149' });
    expect(found[0]!.children!.map((row) => row.name)).toEqual(['c149']);
  });
});

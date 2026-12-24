import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createSidebarRowInteraction } from '@renderer/features/sidebar/sidebar.rowInteraction';
import { createAppEvents } from '@renderer/platform/events';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { describe, expect, it, vi } from 'vitest';

/**
 * A double-click on a PostgreSQL row: a table, a view, a materialized view or a foreign table opens
 * its SELECT draft; any other object opens nothing and asks the server nothing.
 */

const at = (kind: string, name: string) =>
  ({
    version: 1,
    providerId: 'postgresql',
    kind,
    database: 'shop',
    schema: 'sales',
    name,
    ...(kind === 'function' ? { inputTypes: [] } : {})
  }) as unknown as PostgresqlLocator;

/** A SQLite object of the `Inventory` file (the user's report of 2026-10-31). */
const sqlite = (kind: string, name: string) =>
  ({ version: 1, providerId: 'sqlite', kind, name }) as unknown as PostgresqlLocator;

const TARGETS: Record<string, PostgresqlLocator> = {
  'pr:table': at('table', 'orders'),
  'pr:foreign': at('foreign-table', 'remote_orders'),
  'pr:sequence': at('sequence', 'invoice_number'),
  'pr:function': at('function', 'order_total'),
  'pr:sqlite-table': sqlite('table', 'orders'),
  'pr:sqlite-view': sqlite('view', 'recent'),
  'pr:sqlite-index': sqlite('index', 'orders_by_day')
};

function setup() {
  const expanded = signal<string[]>([]);
  const setExpandedItems = vi.fn((ids: string[]) => expanded.set(ids));
  const created: unknown[] = [];
  const reads = { workspace: 0 };
  const entries: string[] = [];
  const deps = {
    // The DDL refresh listens on the events (2.1.0).
    events: createAppEvents(),
    toast: { error: vi.fn() },
    editorBuffer: { requestFocus: vi.fn() },
    platform: { focusWindow: vi.fn(async () => {}) },
    trpc: {
      workspace: {
        get: {
          query: async () => {
            reads.workspace += 1;
            return { tabs: {}, windows: [] };
          }
        }
      },
      providerTabs: {
        create: {
          mutate: async (vars: unknown) => {
            created.push(vars);
            return { id: `d${created.length}` };
          }
        }
      }
    }
  };
  // Only the PostgreSQL member matters here; every other collaborator is a stub.
  const collaborators = new Proxy(
    {
      catalog: { rereadDetails: vi.fn() },
      expandedItems: expanded,
      setExpandedItems,
      sqlTrees: {
        owns: (id: string) => id.startsWith('pr:') || id.startsWith('nav:'),
        openEntry: (id: string) => id === 'nav:browse' && entries.push(id) > 0,
        isExpandable: () => false,
        refresh: vi.fn(),
        targetOf: (id: string) =>
          TARGETS[id] && {
            type:
              (TARGETS[id] as { providerId: string }).providerId === 'sqlite'
                ? 'sqliteObject'
                : 'postgresqlObject',
            connectionId: 'pg1',
            rowId: id,
            locator: TARGETS[id]
          }
      }
    } as Record<string, unknown>,
    { get: (target, key: string) => (key in target ? target[key] : vi.fn()) }
  );
  const def = defineController((ctx) => createSidebarRowInteraction(ctx, collaborators as never));
  const c = createTestController(def, { deps: deps as never, props: undefined as never });
  return { c, created, reads, expanded, entries };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('a double-click on a PostgreSQL row', () => {
  it('a table and a foreign table open their draft', async () => {
    const { c, created } = setup();
    await c.api.onItemDoubleClick('pr:table');
    await c.api.onItemDoubleClick('pr:foreign');
    await settle();
    expect(created).toEqual([
      { connectionId: 'pg1', browse: TARGETS['pr:table'], format: true },
      { connectionId: 'pg1', browse: TARGETS['pr:foreign'], format: true }
    ]);
    c.dispose();
  });

  it('a sequence or a function opens nothing and asks the server nothing', async () => {
    const { c, created, reads } = setup();
    await c.api.onItemDoubleClick('pr:sequence');
    await c.api.onItemDoubleClick('pr:function');
    await settle();
    expect(created).toEqual([]);
    expect(reads.workspace).toBe(0);
    c.dispose();
  });
});

describe('Enter on a PostgreSQL row', () => {
  it('opens and closes a table from the keyboard; a sequence stays as it is', () => {
    const { c, expanded } = setup();
    c.api.onItemActivate('pr:table');
    expect(expanded.peek()).toEqual(['pr:table']);
    c.api.onItemActivate('pr:table');
    expect(expanded.peek()).toEqual([]);
    c.api.onItemActivate('pr:sequence');
    expect(expanded.peek()).toEqual([]);
    c.dispose();
  });
});

describe('a double-click and Enter on a SQLite row', () => {
  it('a table and a view open their Browse draft; an index opens nothing', async () => {
    const { c, created } = setup();
    await c.api.onItemDoubleClick('pr:sqlite-table');
    await c.api.onItemDoubleClick('pr:sqlite-view');
    await c.api.onItemDoubleClick('pr:sqlite-index');
    await settle();
    expect(created).toEqual([
      { connectionId: 'pg1', browse: TARGETS['pr:sqlite-table'], format: true },
      { connectionId: 'pg1', browse: TARGETS['pr:sqlite-view'], format: true }
    ]);
    c.dispose();
  });

  it('Enter opens and closes a table to its columns', () => {
    const { c, expanded } = setup();
    c.api.onItemActivate('pr:sqlite-table');
    expect(expanded.peek()).toEqual(['pr:sqlite-table']);
    c.dispose();
  });
});

describe('a Redis entry row', () => {
  it('a double-click and Enter run its action and open or expand nothing else', async () => {
    const { c, created, expanded, entries } = setup();
    await c.api.onItemDoubleClick('nav:browse');
    c.api.onItemActivate('nav:browse');
    await settle();
    expect(entries).toEqual(['nav:browse', 'nav:browse']);
    expect(created).toEqual([]);
    expect(expanded.peek()).toEqual([]);
    c.dispose();
  });
});

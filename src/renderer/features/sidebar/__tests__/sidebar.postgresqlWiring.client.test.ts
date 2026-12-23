import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createPostgresqlTree } from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlTree';
import { createSidebarExpansionState } from '@renderer/features/sidebar/sidebar.expansion';
import { createSidebarResourcePins } from '@renderer/features/sidebar/sidebar.resourcePins';
import type { NavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The PostgreSQL sidebar's wiring around the member: the expansion save leaves PostgreSQL rows out
 * of `expandedTreeItems`, a profile this build cannot open draws no root, and a pin the cache saw
 * gone is `unavailable`.
 */

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('the expansion save', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('saves no pr: or nav: row in expandedTreeItems', async () => {
    const persisted: string[][] = [];
    const def = defineController((ctx) =>
      createSidebarExpansionState(ctx, {
        uiStateSub: { data: signal({ expandedTreeItems: [] }) },
        persistExpandedItems: ({ items }) => persisted.push(items)
      })
    );
    const c = createTestController(def, { deps: {} as never, props: undefined as never });
    c.api.setExpandedItems(['connection:pg', 'pr:abc', 'nav:def', 'db:m:shop']);
    await vi.advanceTimersByTimeAsync(600);
    expect(persisted).toEqual([['connection:pg', 'db:m:shop']]);
    // The tree still shows them.
    expect(c.api.expandedItems.peek()).toContain('pr:abc');
    c.dispose();
  });
});

const summary = (id: string, availability: 'available' | 'unsupported') => ({
  id,
  providerId: 'postgresql',
  name: id,
  color: null,
  sortOrder: 0,
  configRevision: 1,
  availability
});

describe('the PostgreSQL roots', () => {
  it('a profile this build does not register draws no root', async () => {
    const trpc = {
      providerProfiles: {
        list: {
          query: async () => [summary('pg-ok', 'available'), summary('pg-off', 'unsupported')]
        }
      }
    };
    const navigation = {
      members: signal([]),
      member: () => undefined,
      isSuspended: () => false
    } as unknown as NavigationHost;
    const def = defineController((ctx) =>
      createPostgresqlTree(ctx, { navigation, searchTerm: signal('') })
    );
    const c = createTestController(def, { deps: { trpc } as never, props: undefined as never });
    await settle();
    expect([...c.api.roots.peek().keys()]).toEqual(['pg-ok']);
    expect(c.api.profileCount.peek()).toBe(1);
    c.dispose();
  });

  it('the root says whether its context is open', async () => {
    const trpc = {
      providerProfiles: { list: { query: async () => [summary('pg-ok', 'available')] } }
    };
    const navigation = {
      members: signal([]),
      member: () => undefined,
      isSuspended: () => false
    } as unknown as NavigationHost;
    const statuses = signal<Record<string, 'online' | 'offline'>>({});
    const def = defineController((ctx) =>
      createPostgresqlTree(ctx, {
        navigation,
        searchTerm: signal(''),
        connectionStatuses: statuses
      })
    );
    const c = createTestController(def, { deps: { trpc } as never, props: undefined as never });
    await settle();
    const root = () => c.api.roots.peek().get('pg-ok')?.row;
    expect(root()?.icon).toMatchObject({ kind: 'item', connected: false });
    statuses.set({ 'pg-ok': 'online' });
    expect(root()?.icon).toMatchObject({ connected: true });
    expect(root()?.label).toMatchObject({ connected: true });
    c.dispose();
  });
});

describe('the pinned resources', () => {
  it('an unavailable pin says so; an unknown one does not', async () => {
    const pin = (id: string, state: string) => ({
      id,
      connectionId: 'pg-ok',
      providerId: 'postgresql',
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'table',
        database: 'd',
        schema: 's',
        name: id
      },
      displayName: `s.${id}`,
      pinnedAt: '2026-10-21T00:00:00.000Z',
      state
    });
    const trpc = {
      providerProfiles: { list: { query: async () => [summary('pg-ok', 'available')] } },
      providerCatalog: {
        listPins: { query: async () => [pin('gone', 'unavailable'), pin('maybe', 'unknown')] }
      }
    };
    const def = defineController((ctx) => createSidebarResourcePins(ctx));
    const c = createTestController(def, { deps: { trpc } as never, props: undefined as never });
    await settle();
    expect(
      c.api.resourcePins.peek().map((row) => [row.displayName, row.unavailable, row.connectionName])
    ).toEqual([
      ['s.gone', true, 'pg-ok'],
      ['s.maybe', false, 'pg-ok']
    ]);
    c.dispose();
  });
});

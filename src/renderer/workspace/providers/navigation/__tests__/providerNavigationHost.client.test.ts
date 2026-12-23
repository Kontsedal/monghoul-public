import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { isMongoNavigation } from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.mongoNavigation';
import { encodeTreeId } from '@renderer/utils/treeIds';
import {
  createNavigationHost,
  type NavigationProfile
} from '@renderer/workspace/providers/navigation/providerNavigationHost';
import {
  createNavigationRegistry,
  SHIPPED_NAVIGATION
} from '@renderer/workspace/providers/navigation/providerNavigationRegistry';
import type {
  NavigationMemberApi,
  NavigationMemberProps
} from '@renderer/workspace/providers/navigation/providerNavigationTypes';
import { describe, expect, it, vi } from 'vitest';

/**
 * The navigation host and registry. A test-only provider with entry points and no catalog fields
 * registers beside a fake tree; its member counts its builds, its running effects and its
 * disposals, so a case can tell built, suspended and disposed apart.
 */

const life = { built: [] as string[], running: new Set<string>(), disposed: [] as string[] };

function trackingController(providerId: string, mode: 'tree' | 'entry-points') {
  return defineController((ctx, props: NavigationMemberProps): NavigationMemberApi => {
    life.built.push(props.connectionId);
    // An effect stands for the member's reads: it runs while the member runs.
    ctx.effect(() => {
      life.running.add(props.connectionId);
      return () => life.running.delete(props.connectionId);
    });
    ctx.onDispose(() => life.disposed.push(props.connectionId));
    return { connectionId: props.connectionId, providerId, mode };
  });
}

const REGISTRY = createNavigationRegistry([
  { providerId: 'tree-db', mode: 'tree', controller: trackingController('tree-db', 'tree') },
  // A key browser: entry points, no databases, no collections, no catalog fields.
  {
    providerId: 'keys',
    mode: 'entry-points',
    controller: trackingController('keys', 'entry-points')
  },
  { providerId: 'plain', mode: 'none' }
]);

function setup(initial: readonly NavigationProfile[] | undefined) {
  life.built = [];
  life.running.clear();
  life.disposed = [];
  const expandedItems = signal<readonly string[]>([]);
  const profiles = signal<readonly NavigationProfile[] | undefined>(initial);
  const def = defineController((ctx) =>
    createNavigationHost(ctx, { expandedItems, profiles, registry: REGISTRY })
  );
  const errors: unknown[] = [];
  const c = createTestController(def, {
    deps: {} as never,
    props: undefined as never,
    onError: (error) => {
      errors.push(error);
    }
  });
  const expand = (...ids: string[]) =>
    expandedItems.set([...expandedItems.peek(), ...ids.map((id) => `connection:${id}`)]);
  const collapse = (id: string) =>
    expandedItems.set(expandedItems.peek().filter((item) => item !== `connection:${id}`));
  return { c, expandedItems, profiles, expand, collapse, errors };
}

const PROFILES: NavigationProfile[] = [
  { id: 'a', providerId: 'tree-db' },
  { id: 'b', providerId: 'tree-db' },
  { id: 'k', providerId: 'keys' },
  { id: 'p', providerId: 'plain' },
  { id: 'u', providerId: 'unknown' }
];

describe('the navigation registry', () => {
  it('throws on a provider registered twice', () => {
    const controller = trackingController('x', 'tree');
    expect(() =>
      createNavigationRegistry([
        { providerId: 'x', mode: 'tree', controller },
        { providerId: 'x', mode: 'tree', controller }
      ])
    ).toThrow('Navigation for x is registered twice');
  });

  it('answers no member for a provider with mode none or no registration', () => {
    const props = { connectionId: 'c', expandedItems: signal<readonly string[]>([]) };
    expect(REGISTRY.modeOf('plain')).toBe('none');
    expect(REGISTRY.modeOf('unknown')).toBe('none');
    expect(REGISTRY.member('plain', props)).toBeUndefined();
    expect(REGISTRY.member('unknown', props)).toBeUndefined();
    expect(REGISTRY.member('keys', props)?.props).toBe(props);
    expect(REGISTRY.providerIds).toEqual(['tree-db', 'keys', 'plain']);
  });

  it('ships MongoDB, PostgreSQL, ClickHouse, SQLite and Redis as trees', () => {
    expect(SHIPPED_NAVIGATION.providerIds).toEqual([
      'mongodb',
      'postgresql',
      'clickhouse',
      'sqlite',
      'redis'
    ]);
    for (const id of SHIPPED_NAVIGATION.providerIds) {
      expect(SHIPPED_NAVIGATION.modeOf(id)).toBe('tree');
    }
  });
});

describe('the navigation host', () => {
  it('builds nothing until a connection row expands, then one member keyed by its ID', () => {
    const { c, expand } = setup(PROFILES);
    expect(c.api.members.value).toEqual([]);

    expand('a');
    expect(life.built).toEqual(['a']);
    expect(c.api.member('a')).toEqual({ connectionId: 'a', providerId: 'tree-db', mode: 'tree' });
    expect(c.api.member('b')).toBeUndefined();
    c.dispose();
  });

  it('builds an entry-point provider with no catalog fields, and nothing for a provider with no navigation', () => {
    const { c, expand, errors } = setup(PROFILES);
    expand('k', 'p', 'u');

    expect(life.built).toEqual(['k']);
    // No member is even tried for them: the registry would have none to give.
    expect(errors).toEqual([]);
    expect(c.api.member('k')?.mode).toBe('entry-points');
    expect(c.api.member('p')).toBeUndefined();
    expect(c.api.member('u')).toBeUndefined();
    c.dispose();
  });

  it('waits for the summaries: an expanded row of a profile not yet listed builds nothing', () => {
    const { c, expand, profiles } = setup(undefined);
    expand('a');
    expect(life.built).toEqual([]);

    profiles.set(PROFILES);
    expect(life.built).toEqual(['a']);
    c.dispose();
  });

  it('suspends a collapsed connection and keeps it, and resumes it on the next expand', () => {
    const { c, expand, collapse } = setup(PROFILES);
    expand('a', 'b');
    expect([...life.running].sort()).toEqual(['a', 'b']);

    collapse('a');
    expect(c.api.isSuspended('a')).toBe(true);
    expect(c.api.isSuspended('b')).toBe(false);
    expect([...life.running]).toEqual(['b']);
    // Kept, not rebuilt.
    expect(c.api.member('a')).toBeDefined();
    expect(life.disposed).toEqual([]);

    expand('a');
    expect(c.api.isSuspended('a')).toBe(false);
    expect([...life.running].sort()).toEqual(['a', 'b']);
    expect(life.built).toEqual(['a', 'b']);
    c.dispose();
  });

  it('disposes only the member of a profile that leaves the summaries', () => {
    const { c, expand, profiles } = setup(PROFILES);
    expand('a', 'b');

    profiles.set(PROFILES.filter((profile) => profile.id !== 'a'));

    expect(life.disposed).toEqual(['a']);
    expect(c.api.member('a')).toBeUndefined();
    expect(c.api.member('b')).toBeDefined();
    expect([...life.running]).toEqual(['b']);
    c.dispose();
  });

  it('keeps the members through a summaries re-read with the same profiles', () => {
    const { c, expand, profiles } = setup(PROFILES);
    expand('a');
    const member = c.api.member('a');

    profiles.set(PROFILES.map((profile) => ({ ...profile })));

    expect(c.api.member('a')).toBe(member);
    expect(life.built).toEqual(['a']);
    c.dispose();
  });

  it('suspends every member with the host, and wakes only the expanded ones', () => {
    const { c, expand, collapse } = setup(PROFILES);
    expand('a', 'b');
    collapse('b');

    c.suspend();
    expect(life.running.size).toBe(0);
    c.resume();

    expect([...life.running]).toEqual(['a']);
    c.dispose();
  });
});

describe('the navigation host over the shipped MongoDB member', () => {
  it("reads only its own connection's open lists, and holds only their pages", async () => {
    const page = (connectionId: string, parent: unknown) => ({
      listing: { state: 'complete', listedAt: 1 },
      items: [],
      nextCursor: null,
      connectionId,
      parent
    });
    const listChildren = vi.fn(async (input: { connectionId: string; parent: unknown }) =>
      page(input.connectionId, input.parent)
    );
    const describeChildren = vi.fn(() => new Promise<never>(() => {}));
    const expandedItems = signal<readonly string[]>([]);
    const profiles = signal<readonly NavigationProfile[] | undefined>([
      { id: 'a', providerId: 'mongodb' },
      { id: 'b', providerId: 'mongodb' }
    ]);
    const def = defineController((ctx) => createNavigationHost(ctx, { expandedItems, profiles }));
    const c = createTestController(def, {
      deps: {
        trpc: {
          providerCatalog: {
            listChildren: { query: listChildren },
            describeChildren: { query: describeChildren }
          }
        }
      } as never,
      props: undefined as never
    });

    const dbB = encodeTreeId('db', 'b', 'shop');
    expandedItems.set(['connection:a', 'connection:b', dbB]);
    await vi.waitFor(() => expect(listChildren).toHaveBeenCalledTimes(3));

    const a = c.api.member('a');
    const b = c.api.member('b');
    if (!a || !b || !isMongoNavigation(a) || !isMongoNavigation(b)) throw new Error('members');
    await vi.waitFor(() => expect(b.pages.value.size).toBe(2));
    expect([...a.pages.value.keys()]).toEqual(['connection:a']);
    expect([...b.pages.value.keys()].sort()).toEqual(['connection:b', dbB].sort());
    c.dispose();
  });
});

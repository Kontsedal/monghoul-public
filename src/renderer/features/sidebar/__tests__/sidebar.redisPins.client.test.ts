import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { ContextMenuActions } from '@renderer/features/sidebar/menu/sidebar.menu';
import { pinnedResourceTarget } from '@renderer/features/sidebar/menu/sidebar.postgresqlMenuActions';
import { redisPreviewData } from '@renderer/features/sidebar/providerTrees/redis/sidebar.redisPreview';
import { createResourcePinActions } from '@renderer/features/sidebar/sidebar.resourcePinActions';
import {
  createSidebarResourcePins,
  type PinnedResource
} from '@renderer/features/sidebar/sidebar.resourcePins';
import type { RedisDatabaseItem } from '@shared/providers/redis/redisCatalog';
import type { RedisProfileView } from '@shared/providers/redis/redisProfile';
import { describe, expect, it, vi } from 'vitest';

/**
 * Redis under Pinned and the Redis hover cards: a pin of a key shows with the key icon and its
 * profile's name, unavailable when the last read of its key found it gone; its click opens the key
 * browser; the root and a database draw MongoDB's cards in Redis's words.
 */

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const KEY = {
  version: 1 as const,
  providerId: 'redis' as const,
  kind: 'key' as const,
  database: 0,
  key: { base64: 'c2Vzc2lvbjo0Mg==' }
};

describe('Redis pins under Pinned', () => {
  it('a Redis pin shows with the key icon, unavailable when its key was read gone', async () => {
    const trpc = {
      providerProfiles: {
        list: {
          query: async () => [
            {
              id: 'rd1',
              providerId: 'redis',
              name: 'Sessions',
              color: '#ef4444',
              sortOrder: 0,
              configRevision: 3,
              availability: 'available'
            }
          ]
        }
      },
      providerCatalog: {
        listPins: {
          query: async () => [
            {
              id: 'pp:s',
              connectionId: 'rd1',
              providerId: 'redis',
              locator: KEY,
              displayName: 'db0 session:42',
              pinnedAt: '2026-10-31T00:00:00.000Z',
              // The sidecar marks it from the inspector's read of the key.
              state: 'unavailable'
            }
          ]
        }
      }
    };
    const def = defineController((ctx) => createSidebarResourcePins(ctx));
    const c = createTestController(def, { deps: { trpc } as never, props: undefined as never });
    await settle();
    expect(c.api.resourcePins.peek()).toEqual([
      {
        id: 'pp:s',
        connectionId: 'rd1',
        connectionName: 'Sessions',
        color: '#ef4444',
        displayName: 'db0 session:42',
        kind: 'key',
        unavailable: true,
        providerId: 'redis',
        locator: KEY
      }
    ]);
    c.dispose();
  });

  it("a pin's target is redisPin at its profile's revision, and its click opens the key browser", () => {
    const pin = {
      id: 'pp:s',
      connectionId: 'rd1',
      connectionName: 'Sessions',
      displayName: 'db0 session:42',
      kind: 'key',
      unavailable: false,
      providerId: 'redis',
      locator: KEY
    } as PinnedResource;
    const tree = { profileOf: () => ({ configRevision: 3, name: 'Sessions' }) };
    expect(pinnedResourceTarget('pp:s', [pin], tree)).toEqual({
      type: 'redisPin',
      connectionId: 'rd1',
      configRevision: 3,
      pinId: 'pp:s',
      displayName: 'db0 session:42',
      locator: KEY
    });
    const browse = vi.fn();
    const openMenu = vi.fn();
    const actions = createResourcePinActions({
      resourcePins: signal([pin]),
      sqlTrees: tree,
      openMenu,
      menuActions: () => ({ redis: { browse } }) as unknown as ContextMenuActions
    });
    actions.onOpenPinnedResource('pp:s');
    expect(browse).toHaveBeenCalledWith(expect.objectContaining({ type: 'redisPin' }));
    actions.onPinnedResourceContextMenu('pp:s', { x: 1, y: 2 } as never);
    expect(openMenu.mock.calls[0]?.[0]).toMatchObject({ type: 'redisPin', pinId: 'pp:s' });
  });
});

describe('the Redis hover cards', () => {
  const view = {
    id: 'rd1',
    providerId: 'redis',
    availability: 'available',
    configRevision: 3,
    name: 'Sessions',
    color: null,
    config: {
      version: 1,
      host: 'cache.internal',
      port: 6380,
      database: 0,
      username: '',
      tls: { mode: 'verify-system' },
      connectTimeoutMs: 10_000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-only',
      keySeparator: '',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    settings: { storeResultDocs: 'on', writeProtection: false },
    secrets: { password: 'none', sshPassword: 'none' },
    passwordSaved: false,
    hasPassword: false,
    credentialsRequired: false
  } as unknown as RedisProfileView;
  const facts = {
    databases: 16,
    databasesAssumed: false,
    own: 0,
    counts: 'info' as const,
    counted: 16,
    cut: false
  };
  const db = (database: number, source: 'info' | 'none' = 'info'): RedisDatabaseItem => ({
    id: `pr:${database}`,
    locator: { version: 1, providerId: 'redis', kind: 'database', database },
    kind: 'database',
    name: String(database),
    parentKey: 'root',
    hasChildren: true,
    metadata: { keys: 24, expires: 3, source }
  });
  const listing = (items: RedisDatabaseItem[]) => ({
    items,
    hasMore: false,
    coverage: 'complete' as const,
    listedAt: 1,
    facts
  });

  it("the root's card: host and port, the server's database count, TLS and the shared rows", () => {
    const card = redisPreviewData(
      { connectionId: 'rd1', connectionName: 'Sessions', listing: listing([db(0)]) },
      { view, online: true }
    );
    expect(card).toEqual({
      type: 'connection',
      data: {
        connectionName: 'Sessions',
        engine: 'Redis',
        host: 'cache.internal:6380',
        databaseCount: '16',
        sslEnabled: true,
        sshEnabled: false,
        timeout: 30_000,
        timeoutLabel: 'Command time limit',
        isOnline: true,
        extraRows: [
          { label: 'Access', value: 'Read-only' },
          { label: 'User', value: 'default' }
        ]
      }
    });
    // A closed root has no listing: the card counts nothing it did not read.
    const closed = redisPreviewData(
      { connectionId: 'rd1', connectionName: 'Sessions', listing: undefined },
      { view }
    );
    expect((closed as { data: object }).data).not.toHaveProperty('databaseCount');
    // A refused CONFIG gives a floor, and an IPv6 host is in brackets.
    const floor = redisPreviewData(
      {
        connectionId: 'rd1',
        connectionName: 'Sessions',
        listing: { ...listing([]), facts: { ...facts, databasesAssumed: true } }
      },
      { view: { ...view, config: { ...view.config, host: '::1' } } as RedisProfileView }
    );
    expect(floor).toMatchObject({ data: { databaseCount: '16+', host: '[::1]:6380' } });
    expect(redisPreviewData({ connectionId: 'rd1', connectionName: 'S', listing: undefined })).toBe(
      null
    );
    // A listing read this run has its facts and no Listed time.
    expect((card as { data: object }).data).not.toHaveProperty('listedAt');
  });

  it("an offline root's cached listing says when it was read", () => {
    const { facts: _facts, ...cached } = listing([db(0)]);
    const card = redisPreviewData(
      {
        connectionId: 'rd1',
        connectionName: 'Sessions',
        listing: { ...cached, listedAt: 1_700_000_000_000 }
      },
      { view, online: false }
    );
    expect(card).toMatchObject({
      data: { isOnline: false, listedAt: 1_700_000_000_000 }
    });
    expect((card as { data: object }).data).not.toHaveProperty('databaseCount');
    // A cache entry that was never listed has no time to show.
    const never = redisPreviewData(
      {
        connectionId: 'rd1',
        connectionName: 'Sessions',
        listing: { ...cached, listedAt: null }
      },
      { view, online: false }
    );
    expect((never as { data: object }).data).not.toHaveProperty('listedAt');
  });

  it("a database's card: its key count, none when nobody counted it", () => {
    expect(
      redisPreviewData({
        connectionId: 'rd1',
        connectionName: 'Sessions',
        item: db(15),
        listing: listing([db(15)])
      })
    ).toEqual({
      type: 'database',
      data: {
        dbName: 'db15',
        connectionName: 'Sessions',
        collectionCount: 24,
        childNoun: { one: 'key', many: 'keys' },
        suggestions: []
      }
    });
    const none = redisPreviewData({
      connectionId: 'rd1',
      connectionName: 'Sessions',
      item: db(0, 'none'),
      listing: listing([db(0, 'none')])
    });
    expect(none).toMatchObject({ type: 'database' });
    expect((none as { data: object }).data).not.toHaveProperty('collectionCount');
  });
});

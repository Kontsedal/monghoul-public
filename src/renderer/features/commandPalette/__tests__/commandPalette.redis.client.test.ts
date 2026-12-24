import {
  copyTextFor,
  noteCopied,
  rowActions
} from '@renderer/features/commandPalette/commandPalette.actions';
import { getResultPath } from '@renderer/features/commandPalette/commandPalette.helpers';
import {
  type NavigateEnv,
  navigateTo
} from '@renderer/features/commandPalette/commandPalette.navigate';
import type { PaletteCandidate } from '@renderer/features/commandPalette/commandPalette.types';
import { buildSearchableItems } from '@renderer/features/commandPalette/items/commandPalette.items';
import { buildRedisItems } from '@renderer/features/commandPalette/items/commandPalette.redisItems';
import { buildPreview } from '@renderer/features/commandPalette/preview/commandPalette.preview';
import { keyNamePasteText } from '@renderer/features/redis/keyActions/redisKeyClipboard';
import { asKind, favoriteRow, redisKeyRow } from '@tests/helpers/client/paletteRows';
import { describe, expect, it, vi } from 'vitest';

/**
 * Ctrl+K's Redis rows: a profile, its cached databases as db<N> and its pinned keys, from the lists
 * the app keeps, never a scan; the verbs, Copy, Enter and Mod+Enter of each; a Redis favorite that
 * opens a console and runs nothing.
 */

const PROFILES = [
  { id: 'rd1', providerId: 'redis', name: 'Sessions', color: '#e5484d' },
  { id: 'pg1', providerId: 'postgresql', name: 'Analytics' }
] as never;
const DATABASES = [
  { connectionId: 'rd1', name: '3' },
  { connectionId: 'rd1', name: '0' },
  // Another engine's database is not a Redis row.
  { connectionId: 'pg1', name: 'shop' },
  // Another Redis profile's index is not this profile's row.
  { connectionId: 'rd2', name: '7' }
];
const keyPin = (base64: string, displayName: string) => ({
  id: `pin-${displayName}`,
  connectionId: 'rd1',
  providerId: 'redis',
  locator: { version: 1, providerId: 'redis', kind: 'key', database: 0, key: { base64 } },
  displayName,
  pinnedAt: '2026-11-02T00:00:00.000Z',
  state: 'unknown'
});
const PINS = [
  keyPin(btoa('session:7'), 'session:7'),
  // A database pin is no key row.
  {
    id: 'pin-db',
    connectionId: 'rd1',
    providerId: 'redis',
    locator: { version: 1, providerId: 'redis', kind: 'database', database: 3 },
    displayName: 'db3',
    pinnedAt: '2026-11-02T00:00:00.000Z',
    state: 'unknown'
  }
] as never;

const rows = () => buildRedisItems(PROFILES, DATABASES, PINS);
const rowOf = (id: string) => rows().find((row) => row.id === id) as PaletteCandidate;
const CHORDS = { enter: 'Enter', modEnter: 'Ctrl+Enter', modC: 'Ctrl+C' };

describe("Ctrl+K's Redis rows", () => {
  it('a Redis profile, its databases by number as db<N>, and its pinned keys only', () => {
    expect(
      rows().map((row) => [row.category, row.id, 'dbName' in row ? row.dbName : undefined])
    ).toEqual([
      ['connection', 'connection:rd1', undefined],
      ['database', 'redisDatabase:rd1:0', 'db0'],
      ['database', 'redisDatabase:rd1:3', 'db3'],
      ['collection', 'redisKey:pin-session:7', 'db0']
    ]);
    expect(rowOf('redisKey:pin-session:7')).toMatchObject({
      kind: 'redisKey',
      label: 'session:7',
      providerId: 'redis',
      key: { database: 0, base64: btoa('session:7') }
    });
  });

  it('joins the haystack, with a Redis tab and a Redis favorite named db<N>', () => {
    const items = buildSearchableItems({
      connections: [],
      resources: [],
      pinnedCollections: [],
      favoriteQueries: [
        {
          id: 'f1',
          type: 'query',
          name: 'Lookup',
          code: 'GET a',
          connectionId: 'rd1',
          dbName: '3',
          providerId: 'redis',
          request: {
            version: 1,
            providerId: 'redis',
            kind: 'command',
            database: '3',
            text: 'GET a'
          }
        }
      ] as never,
      closedTabs: [],
      openTabs: [
        {
          id: 't1',
          type: 'redis',
          title: 'db5 console',
          data: { connectionId: 'rd1', providerId: 'redis', database: '5' }
        }
      ],
      placements: new Map(),
      profiles: PROFILES,
      cachedDatabases: DATABASES,
      providerPins: PINS
    });
    expect(
      asKind(
        items.find((item) => item.id === 'openTab:t1'),
        'openTab'
      ).dbName
    ).toBe('db5');
    expect(
      asKind(
        items.find((item) => item.id === 'favorite:f1'),
        'favorite'
      ).dbName
    ).toBe('db3');
    expect(items.some((item) => item.id === 'redisDatabase:rd1:3')).toBe(true);
  });

  it('the verbs and Copy of each row', () => {
    expect(rowActions(rowOf('connection:rd1'), CHORDS).map((a) => a.label)).toEqual([
      'Reveal in sidebar'
    ]);
    expect(rowActions(rowOf('redisDatabase:rd1:3'), CHORDS).map((a) => a.label)).toEqual([
      'Reveal in sidebar',
      'Open key browser',
      'Copy number'
    ]);
    expect(rowActions(rowOf('redisKey:pin-session:7'), CHORDS).map((a) => a.label)).toEqual([
      'Open key',
      'Copy key name'
    ]);
    expect(copyTextFor(rowOf('redisDatabase:rd1:3'))).toBe('3');
    expect(copyTextFor(rowOf('redisKey:pin-session:7'))).toBe('session:7');
    // A key that is not text copies its base64, as the sidebar does.
    const binary = buildRedisItems(PROFILES, [], [
      keyPin('/wA=', 'bin')
    ] as never)[1] as PaletteCandidate;
    expect(copyTextFor(binary)).toBe('/wA=');
    // A pinned key's copy is kept for a paste into a key field; a binary key's and a database's
    // are not.
    noteCopied(rowOf('redisKey:pin-session:7'));
    expect(keyNamePasteText('session:7')).toBe('session:7');
    noteCopied(binary);
    expect(keyNamePasteText('/wA=')).toBeNull();
    noteCopied(rowOf('redisKey:pin-session:7'));
    noteCopied(rowOf('redisDatabase:rd1:3'));
    expect(keyNamePasteText('session:7')).toBeNull();
  });

  it('Enter reveals a database and opens a key; Mod+Enter opens the key browser; nothing scans', async () => {
    const reveal = vi.fn();
    const openRedisKey = vi.fn(async () => ({ tabId: 'tab', windowId: null }));
    // The trap: any other read or write fails the case.
    const trpc = new Proxy(
      {},
      {
        get: () => {
          throw new Error('the palette sent a request');
        }
      }
    );
    const env = {
      trpc,
      events: { revealSqlObject: { emit: reveal } },
      focusWindow: async () => {},
      detachedTabId: null,
      shell: () => undefined,
      defaultCode: () => '',
      openSqlObject: async () => null,
      openRedisKey
    } as unknown as NavigateEnv;
    await navigateTo(env, rowOf('redisDatabase:rd1:3'), 'primary');
    expect(reveal).toHaveBeenCalledWith({
      connectionId: 'rd1',
      locator: { version: 1, providerId: 'redis', kind: 'database', database: 3 },
      label: 'db3'
    });
    await navigateTo(env, rowOf('redisDatabase:rd1:3'), 'secondary');
    await navigateTo(env, rowOf('redisKey:pin-session:7'), 'primary');
    expect(openRedisKey.mock.calls).toEqual([
      ['rd1', 3],
      ['rd1', 0, btoa('session:7')]
    ]);
  });

  it('a palette in a detached window brings the main window forward only for a main tab', async () => {
    const focusWindow = vi.fn(async () => {});
    // The shell names the key's tab as detached, but the sidecar's answer says the main window:
    // a reattach whose refetch is pending. The answer decides.
    const windows: unknown[] = [
      { type: 'main', id: 'main' },
      { type: 'detached', id: 'w-7', tabId: 'kt' }
    ];
    let windowId: string | null = null;
    const env = {
      trpc: {},
      events: { revealSqlObject: { emit: vi.fn() } },
      focusWindow,
      detachedTabId: 'other-tab',
      shell: () => ({ windows }),
      defaultCode: () => '',
      openSqlObject: async () => null,
      openRedisKey: vi.fn(async () => ({ tabId: 'kt', windowId }))
    } as unknown as NavigateEnv;
    await navigateTo(env, rowOf('redisKey:pin-session:7'), 'primary');
    expect(focusWindow).toHaveBeenCalledTimes(1);
    // The key's tab is in a third window: the open brought it forward, the main one stays back.
    windowId = 'w-7';
    focusWindow.mockClear();
    await navigateTo(env, rowOf('redisKey:pin-session:7'), 'primary');
    await navigateTo(env, rowOf('redisDatabase:rd1:3'), 'secondary');
    expect(focusWindow).not.toHaveBeenCalled();
  });

  it('the previews say what Enter does, and a Redis favorite runs nothing', () => {
    const preview = (row: PaletteCandidate) =>
      buildPreview(row, [], { resources: [] } as never, () => '', 'Ctrl+Enter');
    expect(preview(rowOf('redisKey:pin-session:7'))?.footnote).toBe(
      'Enter opens the key browser on this key. It reads this key only.'
    );
    expect(preview(rowOf('redisDatabase:rd1:3'))?.footnote).toBe(
      'Enter reveals it in the sidebar. Ctrl+Enter opens its key browser.'
    );
    const favorite = favoriteRow({
      id: 'favorite:f1',
      connectionId: 'rd1',
      connectionName: 'Sessions',
      favorite: { type: 'query', code: 'GET a', request: { kind: 'command' } } as never
    });
    expect(preview(favorite)).toMatchObject({
      badge: 'favorite · Redis command',
      footnote: 'Enter opens it in a console. It does not run.',
      code: { language: 'plaintext' }
    });
  });
});

describe('the Redis preview joins the path as the row does', () => {
  it('writes connection › database with the row separator', () => {
    const shown = buildPreview(
      redisKeyRow({ label: 'user:1', dbName: 'db0' }),
      [],
      { resources: [] } as never,
      () => ''
    );
    expect(shown?.subtitle).toBe('Cache › db0');
    expect(getResultPath(redisKeyRow({ label: 'user:1', dbName: 'db0' }))).toBe(
      `${shown?.subtitle} › user:1`
    );
  });
});

describe('a pinned Redis key with no name of its own', () => {
  it('is labelled with its database, which its path names once', () => {
    expect(getResultPath(redisKeyRow({ label: 'db0', dbName: 'db0' }))).toBe('Cache › db0');
    expect(getResultPath(redisKeyRow({ label: 'user:1', dbName: 'db0' }))).toBe(
      'Cache › db0 › user:1'
    );
  });
});

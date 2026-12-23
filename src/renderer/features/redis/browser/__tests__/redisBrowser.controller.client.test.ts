import { createTestController } from '@kontsedal/olas-core/testing';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { getShellQuery } from '@renderer/data/queries/workspace';
import {
  type RedisBrowserApi,
  redisBrowserController
} from '@renderer/features/redis/browser/redisBrowser.controller';
import { keyRowId } from '@renderer/features/redis/browser/redisBrowser.rows';
import {
  markRedisIntent,
  takeRedisIntent
} from '@renderer/features/redis/browser/redisBrowserIntents';
import { bandRows } from '@renderer/features/redis/inspector/redisInspector.band';
import { CARRIAGE_RETURN_TEXT } from '@renderer/features/redis/inspector/redisInspector.editRules';
import { openRedisBrowser } from '@renderer/workspace/providers/redis/openRedisBrowser';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The key browser's controller: a new tab from Browse keys scans once and a restore does not;
 * Stop keeps the keys so far and sends no further scan; Scan more sends the cursor; a late
 * answer is dropped; the close stops the action; an edit drops the keys; a profile that saves
 * no password asks once.
 */

type Page = { keys: string[]; cursor: string; ended: string };

/** A hash of two fields, read whole: the inspector's grid shows it. */
const hashRead = (key: string, write: 'allowed' | undefined) => ({
  state: 'ok',
  fact: { key, state: 'ok', type: 'hash', pttl: '-1', size: { command: 'HLEN', count: '2' } },
  value: {
    shape: 'table',
    table: {
      kind: 'tabular',
      columns: ['field', 'value'].map((name, ordinal) => ({
        id: `c${ordinal}`,
        ordinal,
        name,
        typeName: 'bulk',
        format: 'redis-text',
        category: 'text'
      })),
      rows: [
        ['a', '1'],
        ['b', 'x\ry']
      ],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    },
    extra: { fieldTtls: 'unavailable' }
  },
  page: { cursor: '0', next: null, unit: 'fields', kept: 2, cut: null },
  observedAt: 1,
  ...(write ? { write } : {})
});

function setup(
  options: {
    intent?: 'scan';
    /** A pin's key to read on open. */
    goTo?: string;
    accessMode?: 'read-write' | 'read-only';
    tabId?: string;
    separator?: string;
    listMode?: 'list' | 'grouped';
    /** The inspector read's write field. */
    write?: 'allowed';
    /** The answer of the pending-edits guard; none: no command owner. */
    guard?: boolean;
  } = {}
) {
  const tabId = options.tabId ?? `t-${Math.random().toString(36).slice(2)}`;
  const profiles = [
    {
      id: 'rd1',
      providerId: 'redis',
      name: 'Sessions',
      color: '#ef4444',
      sortOrder: 0,
      configRevision: 1,
      availability: 'available'
    }
  ];
  /** Each scan request, and its answer to give. */
  const scans: {
    input: Record<string, unknown>;
    resolve: (page: Page) => void;
    reject: (e: Error) => void;
  }[] = [];
  const trpc = {
    providerProfiles: {
      list: { query: async () => profiles.map((row) => ({ ...row })) },
      setSessionPassword: { mutate: vi.fn(async () => true) },
      // The profile's safe view: its separator, for the grouped mode.
      get: {
        query: vi.fn(async () => ({
          providerId: 'redis',
          availability: 'available',
          config: {
            keySeparator: options.separator ?? ':',
            accessMode: options.accessMode ?? 'read-write'
          }
        }))
      }
    },
    providerCatalog: {
      redisScan: {
        mutate: vi.fn(
          (input: Record<string, unknown>) =>
            new Promise<Page>((resolve, reject) => {
              scans.push({ input, resolve, reject });
            })
        )
      },
      redisScanStop: { mutate: vi.fn(async () => ({ stopped: true })) },
      redisKeyFacts: {
        mutate: vi.fn(async (input: { keys: string[]; sizes?: boolean }) => ({
          facts: input.keys.map((key) =>
            key === btoa('gone')
              ? { key, state: 'gone' }
              : {
                  key,
                  state: 'ok',
                  type: 'hash',
                  pttl: '-1',
                  ...(input.sizes ? { size: { command: 'HLEN', count: '3' } } : {})
                }
          )
        }))
      },
      listPins: { query: async () => [] }
    },
    // The inspector's read: a sized fact and an empty page, or a gone key.
    redisInspector: {
      write: { query: vi.fn(async () => options.write ?? 'unknown') },
      read: {
        mutate: vi.fn(
          async (
            input: { key: string; cursor: string; expect?: string },
            _options?: { signal?: AbortSignal }
          ) =>
            input.key === btoa('gone')
              ? { state: 'gone', fact: { key: input.key, state: 'gone' }, observedAt: 1 }
              : input.key === btoa('table')
                ? hashRead(input.key, options.write)
                : {
                    state: 'ok',
                    fact: {
                      key: input.key,
                      state: 'ok',
                      type: 'hash',
                      pttl: '-1',
                      size: { command: 'HLEN', count: '3' }
                    },
                    value: { shape: 'none', infoCommand: null },
                    page: { cursor: input.cursor, next: null, unit: 'fields', kept: 0, cut: null },
                    observedAt: 1,
                    ...(options.write ? { write: options.write } : {})
                  }
        )
      }
    },
    redisTabs: {
      updateKeys: { mutate: vi.fn(async () => undefined) },
      // The key actions' route: every plan commits.
      applyPlan: {
        mutate: vi.fn(async (_input: { plan: unknown }) => ({
          state: 'committed',
          message: 'The key was renamed.'
        }))
      },
      prepareApply: { mutate: vi.fn() },
      openConsole: { mutate: vi.fn(async (_input: unknown) => ({ tab: { id: 'console-1' } })) }
    }
  };
  const toast = { error: vi.fn(), info: vi.fn(), success: vi.fn() };
  const passwordPrompt = { ask: vi.fn(async (): Promise<string | null> => 'secret') };
  const modals = { openRegistry: vi.fn() };
  if (options.intent) markRedisIntent(tabId, { kind: options.intent });
  if (options.goTo) markRedisIntent(tabId, { kind: 'goTo', key: options.goTo });
  const guard = vi.fn(async () => options.guard ?? true);
  const commands =
    options.guard === undefined
      ? {}
      : { commands: { pendingEdits: () => ({ register: () => () => {}, guard }) } };
  const c = createTestController(redisBrowserController, {
    deps: { trpc, toast, passwordPrompt, modals, ...commands } as never,
    props: {
      tabId,
      connectionId: 'rd1',
      database: 0,
      keys: { pattern: 'user:*', listMode: options.listMode ?? 'list' }
    }
  });
  const api = c.api as RedisBrowserApi;
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { api, c, trpc, scans, profiles, settle, passwordPrompt, tabId, modals, guard, toast };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const keys = (...names: string[]) => names.map((name) => btoa(name));

describe('the key browser controller', () => {
  it('a restored tab scans nothing and says how to start', async () => {
    const t = setup();
    await t.settle();
    expect(t.scans).toEqual([]);
    expect(t.api.line.peek()).toEqual({
      kind: 'note',
      text: 'Scan to list the keys.',
      link: 'scan'
    });
    // The status row's Scan, and Enter on it, run the scan.
    const status = t.api.items.peek().find((item) => item.kind === 'status');
    expect(status?.kind === 'status' && status.line.actions.map((one) => one.label)).toEqual([
      'Scan'
    ]);
    t.api.runLine();
    await t.settle();
    expect(t.scans).toHaveLength(1);
    t.c.dispose();
  });

  it('a new tab from Browse keys runs one action with the saved filter, and saves the filter bar', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    expect(t.scans.length).toBe(1);
    expect(t.scans[0]?.input).toMatchObject({
      connectionId: 'rd1',
      database: 0,
      pattern: 'user:*',
      cursor: '0'
    });
    expect(t.trpc.redisTabs.updateKeys.mutate).toHaveBeenCalledWith({
      tabId: t.tabId,
      keys: { pattern: 'user:*', listMode: 'list' }
    });
    t.scans[0]?.resolve({ keys: keys('user:1', 'user:2'), cursor: '42', ended: 'keys' });
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual(keys('user:1', 'user:2'));
    expect(t.api.line.peek()).toEqual({ kind: 'note', text: '2 keys loaded.', link: 'more' });
    // The intent is taken: none is left for a second controller of the tab.
    expect(takeRedisIntent(t.tabId)).toBeUndefined();
    t.c.dispose();
  });

  it('Scan more sends the cursor and adds only new keys; the end says so', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a', 'b'), cursor: '42', ended: 'keys' });
    await t.settle();
    t.api.scanMore();
    await t.settle();
    expect(t.scans[1]?.input).toMatchObject({ cursor: '42' });
    t.scans[1]?.resolve({ keys: keys('b', 'c'), cursor: '0', ended: 'complete' });
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual(keys('a', 'b', 'c'));
    expect(t.api.line.peek()).toEqual({
      kind: 'note',
      text: 'Scan complete. 3 keys loaded.',
      link: null
    });
    // No Scan more after the end.
    t.api.scanMore();
    await t.settle();
    expect(t.scans.length).toBe(2);
    t.c.dispose();
  });

  it('Stop asks the server to end the action and keeps its keys; nothing scans after', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    const scanId = t.scans[0]?.input['scanId'];
    t.api.stop();
    expect(t.api.scan.peek().phase).toBe('stopping');
    expect(t.trpc.providerCatalog.redisScanStop.mutate).toHaveBeenCalledWith({ scanId });
    t.scans[0]?.resolve({ keys: keys('a'), cursor: '9', ended: 'stopped' });
    await t.settle();
    expect(t.api.line.peek()).toEqual({
      kind: 'note',
      text: 'Stopped. 1 key loaded.',
      link: 'more'
    });
    expect(t.scans.length).toBe(1);
    t.c.dispose();
  });

  it('a new scan drops the late answer of the action it replaced', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.api.setPattern('order:*');
    t.api.startScan();
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('user:1'), cursor: '5', ended: 'keys' });
    t.scans[1]?.resolve({ keys: keys('order:1'), cursor: '0', ended: 'complete' });
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual(keys('order:1'));
    t.c.dispose();
  });

  it("the tab's close stops a running action", async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    const scanId = t.scans[0]?.input['scanId'];
    t.c.dispose();
    expect(t.trpc.providerCatalog.redisScanStop.mutate).toHaveBeenCalledWith({ scanId });
  });

  it("Export keys opens the window with the tab's pattern and type", () => {
    const t = setup();
    t.api.setTypeFilter('zset');
    t.api.exportKeys();
    expect(t.modals.openRegistry).toHaveBeenCalledWith('export-collection', {
      connectionId: 'rd1',
      dbName: '0',
      collectionName: 'db0',
      redis: { database: 0, pattern: 'user:*', type: 'zset', source: 'tab' }
    });
    t.c.dispose();
  });

  it("Export keys with a bad pattern or type shows the field's error and opens nothing", () => {
    const t = setup();
    t.api.setPattern('a'.repeat(5000));
    t.api.exportKeys();
    expect(t.api.patternError.peek()).toBe('The pattern is longer than 4 KiB. Use the console.');
    t.api.setPattern('*');
    t.api.setTypeFilter('a b');
    t.api.exportKeys();
    expect(t.api.typeError.peek()).not.toBeNull();
    expect(t.modals.openRegistry).not.toHaveBeenCalled();
    t.c.dispose();
  });

  it('a pattern over 4 KiB sends nothing and says so under the field', async () => {
    const t = setup();
    t.api.setPattern('a'.repeat(5000));
    t.api.startScan();
    await t.settle();
    expect(t.scans).toEqual([]);
    expect(t.api.patternError.peek()).toBe('The pattern is longer than 4 KiB. Use the console.');
    t.api.setPattern('a*');
    expect(t.api.patternError.peek()).toBeNull();
    t.c.dispose();
  });

  it('an error shows the route words with Retry, which runs the same action again', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.reject(new Error('NOPERM this user has no permissions'));
    await t.settle();
    expect(t.api.line.peek()).toEqual({
      kind: 'error',
      text: 'NOPERM this user has no permissions',
      link: 'retry'
    });
    t.api.runLine();
    await t.settle();
    expect(t.scans[1]?.input).toMatchObject({ cursor: '0' });
    t.c.dispose();
  });

  it('a profile that saves no password asks once, then runs the action again', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.reject(new Error('PASSWORD_REQUIRED'));
    await t.settle();
    expect(t.passwordPrompt.ask).toHaveBeenCalledTimes(1);
    expect(t.scans.length).toBe(2);
    t.c.dispose();
  });

  it('an Other type outside the saved rule says so and scans nothing; a module type scans', async () => {
    const t = setup();
    await t.settle();
    t.api.setTypeFilter('has space');
    t.api.startScan();
    await t.settle();
    expect(t.api.typeError.peek()).toBe('A type is up to 64 letters, digits, _, . or -.');
    expect(t.scans).toEqual([]);
    // The error follows the field once shown.
    t.api.setTypeFilter('MBbloom--');
    expect(t.api.typeError.peek()).toBeNull();
    t.api.startScan();
    await t.settle();
    expect(t.scans[0]?.input).toMatchObject({ type: 'MBbloom--', cursor: '0' });
    t.c.dispose();
  });

  it('the action stays running during the prompt, and a close then sends no scan', async () => {
    const t = setup({ intent: 'scan' });
    let answer: (value: string | null) => void = () => {};
    t.passwordPrompt.ask.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await t.settle();
    t.scans[0]?.reject(new Error('PASSWORD_REQUIRED'));
    await t.settle();
    expect(t.api.scan.peek().phase).toBe('scanning');
    expect(t.api.line.peek().text).not.toContain('Scan complete');
    t.c.dispose();
    answer('secret');
    await t.settle();
    expect(t.scans.length).toBe(1);
  });

  it('Scan more keeps the pattern and the type of the scan, not the unsent ones', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('user:1'), cursor: '7', ended: 'stopped' });
    await t.settle();
    t.api.setTypeFilter('zset');
    t.api.setPattern('other:*');
    t.api.scanMore();
    await t.settle();
    expect(t.scans[1]?.input).toMatchObject({ pattern: 'user:*', cursor: '7' });
    expect(t.scans[1]?.input['type']).toBeUndefined();
    // A mode change saves the scanned filter too.
    t.api.setListMode('grouped');
    expect(t.trpc.redisTabs.updateKeys.mutate).toHaveBeenLastCalledWith({
      tabId: t.tabId,
      keys: { pattern: 'user:*', listMode: 'grouped' }
    });
    // A new scan takes the typed ones.
    t.api.startScan();
    await t.settle();
    expect(t.scans[2]?.input).toMatchObject({ pattern: 'other:*', type: 'zset', cursor: '0' });
    t.c.dispose();
  });

  it('the groups of a new scan run in the list mode hold only its keys', async () => {
    const t = setup({ intent: 'scan', listMode: 'grouped' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a:1', 'a:2', 'b:1'), cursor: '7', ended: 'keys' });
    await t.settle();
    t.api.items.peek();
    t.api.setListMode('list');
    t.api.items.peek();
    t.api.setPattern('a:*');
    t.api.startScan();
    await t.settle();
    t.scans[1]?.resolve({ keys: keys('a:1', 'a:2', 'a:3', 'a:4'), cursor: '0', ended: 'complete' });
    await t.settle();
    t.api.setListMode('grouped');
    const groups = t.api.items
      .peek()
      .flatMap((item) => (item.kind === 'group' ? [`${item.label}=${item.count}`] : []));
    expect(groups).toEqual(['a=4']);
    t.c.dispose();
  });

  it('Scan more from the status line puts the cursor on the first new key', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a', 'b'), cursor: '7', ended: 'keys' });
    await t.settle();
    const status = t.api.items.peek().find((item) => item.kind === 'status');
    t.api.setCursor(status?.id ?? '');
    t.api.runLine();
    await t.settle();
    t.scans[1]?.resolve({ keys: keys('c', 'd'), cursor: '0', ended: 'complete' });
    await t.settle();
    expect(t.api.cursorId.peek()).toBe(`k:${btoa('c')}`);
    // A new scan leaves a cursor on the status line where it is.
    t.api.startScan();
    t.api.setCursor(status?.id ?? '');
    await t.settle();
    t.scans[2]?.resolve({ keys: keys('e'), cursor: '9', ended: 'keys' });
    await t.settle();
    expect(t.api.cursorId.peek()).toBe(status?.id);
    t.c.dispose();
  });

  it('closing a group that holds the cursor puts the cursor on the group', async () => {
    const t = setup({ intent: 'scan', listMode: 'grouped' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a:1', 'a:2'), cursor: '0', ended: 'complete' });
    await t.settle();
    const group = t.api.items.peek().find((item) => item.kind === 'group');
    t.api.toggleGroup(group?.id ?? '');
    t.api.setCursor(`k:${btoa('a:2')}`);
    t.api.toggleGroup(group?.id ?? '');
    expect(t.api.cursorId.peek()).toBe(group?.id);
    t.c.dispose();
  });

  it('an edit of the profile drops the keys and scans nothing by itself', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a'), cursor: '9', ended: 'keys' });
    await t.settle();
    const first = t.profiles[0];
    if (first) first.configRevision = 2;
    void providerProfilesListQuery.invalidate();
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual([]);
    expect(t.api.line.peek().text).toBe('The connection changed. Scan again.');
    expect(t.scans.length).toBe(1);
    t.c.dispose();
  });

  it('the cursor moves over the rows and Enter on the status line runs its link', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a'), cursor: '9', ended: 'keys' });
    await t.settle();
    t.api.moveCursor('End');
    expect(t.api.cursorId.peek()).toBe(t.api.items.peek().at(-1)?.id);
    t.api.runLine();
    await t.settle();
    expect(t.scans[1]?.input).toMatchObject({ cursor: '9' });
    t.c.dispose();
  });
});

describe('the facts of the rows in view', () => {
  it('reads the keys in view once, and a new scan forgets them', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a', 'b'), cursor: '9', ended: 'keys' });
    await t.settle();
    t.api.showKeys(keys('a', 'b'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(t.trpc.providerCatalog.redisKeyFacts.mutate).toHaveBeenCalledWith({
      connectionId: 'rd1',
      database: 0,
      keys: keys('a', 'b'),
      sizes: false
    });
    expect(t.api.facts.peek().size).toBe(2);
    t.api.refreshFacts();
    expect(t.api.facts.peek().size).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(t.trpc.providerCatalog.redisKeyFacts.mutate).toHaveBeenCalledTimes(2);
    t.api.startScan();
    expect(t.api.facts.peek().size).toBe(0);
    t.c.dispose();
  });
});

describe('Open in Console on a type with no view', () => {
  it('opens a console draft of this database that holds the command and runs nothing', async () => {
    const t = setup();
    t.api.keyActions.openInConsole('BF.INFO "bf:1"');
    await t.settle();
    expect(t.trpc.redisTabs.openConsole.mutate).toHaveBeenCalledWith({
      connectionId: 'rd1',
      database: 0,
      title: 'BF.INFO "bf:1"',
      text: 'BF.INFO "bf:1"'
    });
    t.c.dispose();
  });
});

describe('the grouped mode', () => {
  it("groups the loaded keys by the profile's separator and saves the mode", async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('user:1', 'user:2', 'app'), cursor: '9', ended: 'keys' });
    await t.settle();
    expect(t.api.items.peek().map((item) => item.kind)).toEqual(['key', 'key', 'key', 'status']);
    t.api.setListMode('grouped');
    expect(t.api.items.peek().map((item) => item.kind)).toEqual(['group', 'key', 'status']);
    expect(t.trpc.redisTabs.updateKeys.mutate).toHaveBeenLastCalledWith({
      tabId: t.tabId,
      keys: { pattern: 'user:*', listMode: 'grouped' }
    });
    // Right opens the group under the cursor, and a Scan more adds to the open group.
    t.api.moveCursor('Home');
    t.api.moveCursor('ArrowRight');
    expect(t.api.items.peek().map((item) => item.kind)).toEqual([
      'group',
      'key',
      'key',
      'key',
      'status'
    ]);
    t.api.scanMore();
    await t.settle();
    t.scans[1]?.resolve({ keys: keys('user:3'), cursor: '0', ended: 'complete' });
    await t.settle();
    const group = t.api.items.peek()[0];
    expect(group).toMatchObject({ kind: 'group', count: 3, open: true });
    // Left on the open group closes it.
    t.api.moveCursor('ArrowLeft');
    expect(t.api.items.peek().map((item) => item.kind)).toEqual(['group', 'key', 'status']);
    t.c.dispose();
  });

  it('another separator groups again and is saved with the tab; a profile with none shows the list', async () => {
    const t = setup({ intent: 'scan', listMode: 'grouped' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('x/y', 'z:w'), cursor: '9', ended: 'keys' });
    await t.settle();
    expect(t.api.items.peek().filter((item) => item.kind === 'group').length).toBe(1);
    t.api.setSeparator('/');
    expect(t.api.separator.peek()).toBe('/');
    expect(t.trpc.redisTabs.updateKeys.mutate).toHaveBeenLastCalledWith({
      tabId: t.tabId,
      keys: { pattern: 'user:*', listMode: 'grouped', separator: '/' }
    });
    const groups = t.api.items.peek().filter((item) => item.kind === 'group');
    expect(groups.map((item) => (item.kind === 'group' ? item.label : ''))).toEqual(['x']);
    t.c.dispose();

    const none = setup({ intent: 'scan', listMode: 'grouped', separator: '' });
    await none.settle();
    none.scans[0]?.resolve({ keys: keys('a:b'), cursor: '9', ended: 'keys' });
    await none.settle();
    expect(none.api.separator.peek()).toBe('');
    expect(none.api.items.peek().map((item) => item.kind)).toEqual(['key', 'status']);
    none.c.dispose();
  });
});

describe('the inspector, Go to key and the filter', () => {
  it('a selected key reads through redisInspector.read; a group opens and reads nothing', async () => {
    const t = setup({ intent: 'scan', listMode: 'grouped' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a:1', 'b'), cursor: '9', ended: 'keys' });
    await t.settle();
    t.trpc.providerCatalog.redisKeyFacts.mutate.mockClear();
    const group = t.api.items.peek().find((item) => item.kind === 'group');
    t.api.select(group?.id ?? '');
    expect(t.api.inspector.peek()).toBeNull();
    expect(t.api.items.peek().map((item) => item.kind)).toEqual(['group', 'key', 'key', 'status']);
    const key = t.api.items.peek().find((item) => item.kind === 'key' && item.base64 === btoa('b'));
    t.api.select(key?.id ?? '');
    expect(t.api.cursorId.peek()).toBe(key?.id);
    await t.settle();
    expect(t.trpc.redisInspector.read.mutate).toHaveBeenCalledWith(
      { connectionId: 'rd1', database: 0, key: btoa('b'), cursor: '0' },
      { signal: expect.any(AbortSignal) }
    );
    // The sized facts read of the key facts route is the list's only.
    expect(t.trpc.providerCatalog.redisKeyFacts.mutate).not.toHaveBeenCalledWith(
      expect.objectContaining({ sizes: true })
    );
    expect(t.api.inspector.peek()).toMatchObject({
      base64: btoa('b'),
      phase: 'done',
      goTo: false,
      answer: 'ok',
      fact: { size: { command: 'HLEN', count: '3' } }
    });
    // Close empties the inspector and keeps the list and its cursor.
    t.api.closeInspector();
    expect(t.api.inspector.peek()).toBeNull();
    expect(t.api.cursorId.peek()).toBe(key?.id);
    // A click on the row opens the key again.
    t.api.select(key?.id ?? '');
    await t.settle();
    expect(t.api.inspector.peek()).toMatchObject({ base64: btoa('b'), answer: 'ok' });
    // A new scan clears the inspector.
    t.api.startScan();
    expect(t.api.inspector.peek()).toBeNull();
    t.c.dispose();
  });

  it('Go to key reads the typed key, puts the cursor on a loaded row, and words a bad escape', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('user:1'), cursor: '9', ended: 'keys' });
    await t.settle();
    t.api.goToKey('a\\q');
    expect(t.api.goToError.peek()).toBe('Write a byte as \\xNN, a backslash as \\\\.');
    expect(t.api.inspector.peek()).toBeNull();
    t.api.goToKey('user:1');
    expect(t.api.goToError.peek()).toBeNull();
    expect(t.api.cursorId.peek()).toBe(t.api.items.peek().find((item) => item.kind === 'key')?.id);
    t.api.goToKey('gone');
    await t.settle();
    expect(t.api.inspector.peek()).toMatchObject({
      base64: btoa('gone'),
      goTo: true,
      answer: 'gone',
      fact: { state: 'gone' }
    });
    // The list is the scan's: Go to key adds no row.
    expect(t.api.scan.peek().keys).toEqual(keys('user:1'));
    t.c.dispose();
  });

  it('a key read that needs the password asks once, then reads again', async () => {
    const t = setup();
    let first = true;
    const answer = t.trpc.redisInspector.read.mutate.getMockImplementation();
    t.trpc.redisInspector.read.mutate.mockImplementation(async (input, options) => {
      if (first) {
        first = false;
        throw new Error('PASSWORD_REQUIRED');
      }
      return (answer as (i: typeof input, o: typeof options) => Promise<never>)(input, options);
    });
    t.api.goToKey('user:7');
    await t.settle();
    expect(t.passwordPrompt.ask).toHaveBeenCalledTimes(1);
    expect(t.api.inspector.peek()).toMatchObject({ base64: btoa('user:7'), phase: 'done' });
    expect(t.api.inspector.peek()?.error).toBeUndefined();
    t.c.dispose();
  });

  it('an empty Go to key reads nothing; a hidden row keeps the cursor; the empty key matches no filter', async () => {
    const t = setup({ intent: 'scan', listMode: 'grouped' });
    await t.settle();
    t.scans[0]?.resolve({ keys: ['', ...keys('a:1', 'b')], cursor: '9', ended: 'keys' });
    await t.settle();
    t.trpc.redisInspector.read.mutate.mockClear();
    t.api.goToKey('');
    await t.settle();
    expect(t.trpc.redisInspector.read.mutate).not.toHaveBeenCalled();
    expect(t.api.inspector.peek()).toBeNull();
    // `a:1` is under the closed group `a`: Go to key reads it and leaves the cursor.
    t.api.setCursor(`k:${btoa('b')}`);
    t.api.goToKey('a:1');
    expect(t.api.cursorId.peek()).toBe(`k:${btoa('b')}`);
    expect(t.api.inspector.peek()?.base64).toBe(btoa('a:1'));
    t.api.setListMode('list');
    t.api.setFilter('key');
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(t.api.items.peek().filter((item) => item.kind === 'key')).toEqual([]);
    t.c.dispose();
  });

  it("a pin's key opens in the inspector and nothing scans", async () => {
    const t = setup({ goTo: btoa('user:7') });
    await t.settle();
    expect(t.scans).toEqual([]);
    expect(t.api.inspector.peek()).toMatchObject({ base64: btoa('user:7'), phase: 'done' });
    t.c.dispose();
  });

  it('the filter narrows the loaded keys after 100 ms, any case, and the line counts the matches', async () => {
    vi.useFakeTimers();
    try {
      const t = setup({ intent: 'scan' });
      await vi.advanceTimersByTimeAsync(0);
      t.scans[0]?.resolve({
        keys: keys('User:1', 'order:2', 'user:3'),
        cursor: '9',
        ended: 'keys'
      });
      await vi.advanceTimersByTimeAsync(0);
      t.api.setFilter(' USER ');
      expect(t.api.filterText.peek()).toBe(' USER ');
      await vi.advanceTimersByTimeAsync(99);
      expect(t.api.items.peek().filter((item) => item.kind === 'key').length).toBe(3);
      await vi.advanceTimersByTimeAsync(1);
      const shown = t.api.items.peek().filter((item) => item.kind === 'key');
      expect(shown.map((item) => (item.kind === 'key' ? item.base64 : ''))).toEqual(
        keys('User:1', 'user:3')
      );
      expect(t.api.line.peek().text).toContain('2');
      t.api.setFilter('');
      await vi.advanceTimersByTimeAsync(100);
      expect(t.api.items.peek().filter((item) => item.kind === 'key').length).toBe(3);
      t.c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a read-only profile shows so; the read-write one does not', async () => {
    const ro = setup({ accessMode: 'read-only' });
    await ro.settle();
    expect(ro.api.readOnly.peek()).toBe(true);
    ro.c.dispose();
    const rw = setup();
    await rw.settle();
    expect(rw.api.readOnly.peek()).toBe(false);
    rw.c.dispose();
  });
});

describe('openRedisBrowser', () => {
  const deps = (existed: boolean, windowId: string | null = null) => ({
    trpc: {
      redisTabs: {
        open: { mutate: vi.fn(async () => ({ tab: { id: 'kt' }, existed, windowId })) }
      }
    },
    toast: { error: vi.fn() },
    platform: { focusWindow: vi.fn(async () => {}) }
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends the key to the route, marks nothing here, and focuses no window for a main tab', async () => {
    const fresh = deps(false);
    expect(await openRedisBrowser(fresh as never, { connectionId: 'rd1', database: 2 })).toEqual({
      tabId: 'kt',
      windowId: null
    });
    expect(fresh.trpc.redisTabs.open.mutate).toHaveBeenCalledWith({
      connectionId: 'rd1',
      database: 2
    });
    // The intent comes back from the sidecar to the window that shows the tab.
    expect(takeRedisIntent('kt')).toBeUndefined();
    const pin = deps(true);
    await openRedisBrowser(pin as never, { connectionId: 'rd1', database: 2, key: 'YQ==' });
    expect(pin.trpc.redisTabs.open.mutate).toHaveBeenCalledWith({
      connectionId: 'rd1',
      database: 2,
      key: 'YQ=='
    });
    expect(takeRedisIntent('kt')).toBeUndefined();
    expect(pin.platform.focusWindow).not.toHaveBeenCalled();
  });

  it('brings forward the window the sidecar names, not the one a stale shell names', async () => {
    // The shell still says the tab is in the main window: a detach whose refetch is pending.
    const peek = vi.spyOn(getShellQuery, 'peek').mockReturnValue({
      windows: [{ type: 'main', id: 'main' }]
    } as never);
    const pin = deps(true, 'w-7');
    expect(
      await openRedisBrowser(pin as never, { connectionId: 'rd1', database: 2, key: 'YQ==' })
    ).toEqual({ tabId: 'kt', windowId: 'w-7' });
    expect(pin.platform.focusWindow).toHaveBeenCalledWith('w-7');
    // A reattach whose refetch is pending: the shell still names the old detached window.
    peek.mockReturnValue({
      windows: [
        { type: 'main', id: 'main' },
        { type: 'detached', id: 'w-7', tabId: 'kt' }
      ]
    } as never);
    const back = deps(true, null);
    await openRedisBrowser(back as never, { connectionId: 'rd1', database: 2, key: 'YQ==' });
    expect(back.platform.focusWindow).not.toHaveBeenCalled();
  });

  it('a refused open says so', async () => {
    const refused = {
      trpc: {
        redisTabs: {
          open: {
            mutate: vi.fn(async () => {
              throw new Error('Connection rd1 is not a Redis connection');
            })
          }
        }
      },
      toast: { error: vi.fn() }
    };
    expect(
      await openRedisBrowser(refused as never, { connectionId: 'rd1', database: 0 })
    ).toBeNull();
    expect(refused.toast.error).toHaveBeenCalledWith('Could not open the key browser', {
      detail: 'Connection rd1 is not a Redis connection'
    });
  });
});

describe("the row menu's Edit Value in the controller", () => {
  it('opens the cell editor on a row on the page, and shows the refusal of a lone CR', async () => {
    const t = setup({ write: 'allowed' });
    await t.settle();
    t.api.goToKey('table');
    await t.settle();
    t.api.rowEdit.open('edit', 0);
    expect(t.api.rowEdit.opened.peek()).toBeNull();
    expect(t.api.inspectorTable.edit?.editing.peek()).toMatchObject({ rowIndex: 0, text: '1' });
    t.api.inspectorTable.edit?.cancel();
    t.api.rowEdit.open('edit', 1);
    expect(t.api.rowEdit.opened.peek()).toBeNull();
    expect(t.api.inspectorTable.edit?.editing.peek()).toBeNull();
    expect(t.api.rowEdit.refused.peek()).toBe(CARRIAGE_RETURN_TEXT);
    t.c.dispose();
  });
});

describe('a draft keeps its key on view', () => {
  const del = { kind: 'hash-delete', field: btoa('f'), before: btoa('v') } as const;

  it('a scan keeps the key and its draft; a profile edit makes the draft stale', async () => {
    const t = setup({ intent: 'scan', write: 'allowed' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a'), cursor: '9', ended: 'keys' });
    await t.settle();
    t.api.goToKey('a');
    await t.settle();
    expect(t.api.edit.stage(del)).toBeNull();
    t.api.startScan();
    expect(t.api.inspector.peek()).toMatchObject({ base64: btoa('a') });
    expect(t.api.edit.count.peek()).toBe(1);
    const first = t.profiles[0];
    if (first) first.configRevision = 2;
    void providerProfilesListQuery.invalidate();
    await t.settle();
    expect(t.api.inspector.peek()).toMatchObject({ base64: btoa('a') });
    expect(t.api.edit.stale.peek()).toBe('refreshed');
    t.c.dispose();
  });

  it('a Refresh with nothing changed keeps the draft; a change makes it stale', async () => {
    const t = setup({ write: 'allowed' });
    await t.settle();
    t.api.goToKey('table');
    await t.settle();
    const edit = {
      kind: 'hash-set',
      field: btoa('a'),
      before: btoa('1'),
      after: btoa('2')
    } as const;
    expect(t.api.edit.stage(edit)).toBeNull();
    t.api.refreshInspector();
    expect(t.api.edit.stale.peek()).toBe('refreshed');
    await t.settle();
    expect(t.api.edit.stale.peek()).toBeNull();
    expect(t.api.edit.count.peek()).toBe(1);
    // Another client set field a: the read shows it, so the draft stays stale.
    const answer = hashRead(btoa('table'), 'allowed');
    t.trpc.redisInspector.read.mutate.mockImplementation(
      async () =>
        ({
          ...answer,
          value: {
            ...answer.value,
            table: {
              ...answer.value.table,
              rows: [
                ['a', '9'],
                ['b', `x${String.fromCharCode(13)}y`]
              ]
            }
          }
        }) as never
    );
    t.api.refreshInspector();
    await t.settle();
    expect(t.api.edit.stale.peek()).toBe('refreshed');
    t.c.dispose();
  });

  /** The hash read of `table` with these rows, and a next page when `next` is set. */
  const tableRead = (rows: string[][], next: string | null = null) => {
    const answer = hashRead(btoa('table'), 'allowed');
    return {
      ...answer,
      value: { ...answer.value, table: { ...answer.value.table, rows } },
      page: { ...answer.page, next, kept: rows.length }
    } as never;
  };

  it("keepMine wiring: after a conflict the line shows the new value, and Keep my changes rebases on the inspector's read", async () => {
    const t = setup({ write: 'allowed' });
    await t.settle();
    t.api.goToKey('table');
    await t.settle();
    expect(
      t.api.edit.stage({ kind: 'hash-set', field: btoa('a'), before: btoa('1'), after: btoa('2') })
    ).toBeNull();
    // Another client set field a to 9: the Apply's check answers a conflict, and the read after
    // it shows the new value.
    t.trpc.redisTabs.applyPlan.mutate.mockResolvedValueOnce({
      state: 'conflict',
      message: 'Another client changed the value you edited. Nothing was written.'
    } as never);
    t.trpc.redisInspector.read.mutate.mockImplementation(async () =>
      tableRead([
        ['a', '9'],
        ['b', '2']
      ])
    );
    await t.api.edit.apply();
    await t.settle();
    expect(t.api.edit.stale.peek()).toBe('conflict');
    expect(t.api.edit.lines.peek().map((one) => one.text)).toEqual([
      'Set field "a" to "2" (now "9")'
    ]);
    expect(t.api.edit.canKeep.peek()).toBe(true);
    expect(t.api.edit.keepMine()).toBeNull();
    expect([...(t.api.edit.draft.peek()?.changes.values() ?? [])]).toEqual([
      { kind: 'hash-set', field: btoa('a'), before: btoa('9'), after: btoa('2') }
    ]);
    expect(t.api.edit.outcome.peek()?.text).toBe(
      'Your changes now apply to the new values. Apply writes over 1 value another client changed.'
    );
    t.c.dispose();
  });

  it('a Refresh whose read is one page that does not show an edited field offers Check them', async () => {
    const t = setup({ write: 'allowed' });
    await t.settle();
    t.api.goToKey('table');
    await t.settle();
    expect(
      t.api.edit.stage({ kind: 'hash-set', field: btoa('a'), before: btoa('1'), after: btoa('2') })
    ).toBeNull();
    expect(
      t.api.edit.stage({ kind: 'hash-set', field: btoa('b'), before: null, after: btoa('3') })
    ).toBeNull();
    // The new read is one page of many, and field b is not on it.
    t.trpc.redisInspector.read.mutate.mockImplementation(async () => tableRead([['a', '1']], '9'));
    t.api.refreshInspector();
    await t.settle();
    expect(t.api.edit.stale.peek()).toBe('refreshed');
    expect(t.api.edit.unchecked.peek()).toBe(true);
    t.c.dispose();
  });

  it('a Refresh whose read failed, then one that matches, keeps the draft', async () => {
    const t = setup({ write: 'allowed' });
    await t.settle();
    t.api.goToKey('table');
    await t.settle();
    const edit = {
      kind: 'hash-set',
      field: btoa('a'),
      before: btoa('1'),
      after: btoa('2')
    } as const;
    expect(t.api.edit.stage(edit)).toBeNull();
    t.trpc.redisInspector.read.mutate.mockRejectedValueOnce(new Error('The connection closed.'));
    t.api.refreshInspector();
    await t.settle();
    expect(t.api.inspector.peek()?.error).toBe('The connection closed.');
    expect(t.api.edit.stale.peek()).toBe('refreshed');
    t.api.refreshInspector();
    await t.settle();
    expect(t.api.edit.stale.peek()).toBeNull();
    t.c.dispose();
  });

  it('with no draft, a profile edit clears the key on view', async () => {
    const t = setup({ write: 'allowed' });
    await t.settle();
    t.api.goToKey('a');
    await t.settle();
    expect(t.api.inspector.peek()).toMatchObject({ base64: btoa('a') });
    const first = t.profiles[0];
    if (first) first.configRevision = 3;
    void providerProfilesListQuery.invalidate();
    await t.settle();
    expect(t.api.inspector.peek()).toBeNull();
    t.c.dispose();
  });

  it("a pin's Go to key with a draft asks first, and No keeps the key", async () => {
    const t = setup({ write: 'allowed', guard: false });
    await t.settle();
    t.api.goToKey('a');
    await t.settle();
    expect(t.api.edit.stage(del)).toBeNull();
    markRedisIntent(t.tabId, { kind: 'goTo', key: btoa('b') });
    await t.settle();
    expect(t.guard).toHaveBeenCalledWith(t.tabId, expect.anything(), 'Opening another key');
    expect(t.api.inspector.peek()).toMatchObject({ base64: btoa('a') });
    t.c.dispose();
  });
});

describe('the list after a key action', () => {
  it('a rename moves the key in the groups; a new name outside the pattern leaves the list', async () => {
    const t = setup({ intent: 'scan', listMode: 'grouped', write: 'allowed' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('user:1', 'user:2'), cursor: '9', ended: 'keys' });
    await t.settle();
    t.api.goToKey('user:1');
    await t.settle();
    expect(t.api.write.peek()).toBe('allowed');
    expect(await t.api.keyWrites.rename(btoa('user:3'))).toBeNull();
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual(keys('user:2', 'user:3'));
    // The trie is built again: the group holds the new name, not the old one.
    const user = t.api.items.peek().find((item) => item.kind === 'group');
    if (user) t.api.select(user.id);
    const names = t.api.items
      .peek()
      .flatMap((item) => (item.kind === 'key' ? [atob(item.base64)] : []));
    expect(names).toEqual(['user:2', 'user:3']);
    expect(t.api.inspector.peek()).toMatchObject({ base64: btoa('user:3') });
    expect(await t.api.keyWrites.rename(btoa('other'))).toBeNull();
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual(keys('user:2'));
    t.c.dispose();
  });
});

describe('the list port after a key action', () => {
  const row = (name: string) => keyRowId(btoa(name));

  it('after a Delete the cursor goes to the next row, after a Rename to the new name', async () => {
    const t = setup({ intent: 'scan', write: 'allowed' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('user:1', 'user:2', 'user:3'), cursor: '9', ended: 'keys' });
    await t.settle();
    t.api.goToKey('user:2');
    await t.settle();
    expect(t.api.cursorId.peek()).toBe(row('user:2'));
    await t.api.keyWrites.remove();
    await t.settle();
    expect(t.api.cursorId.peek()).toBe(row('user:3'));
    t.api.goToKey('user:3');
    await t.settle();
    expect(await t.api.keyWrites.rename(btoa('user:9'))).toBeNull();
    await t.settle();
    expect(t.api.cursorId.peek()).toBe(row('user:9'));
    // The last key's row goes: the cursor takes the key before it, not the status row.
    await t.api.keyWrites.remove();
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual(keys('user:1'));
    expect(t.api.cursorId.peek()).toBe(row('user:1'));
    // A rename out of the pattern moves the cursor to the next row, as a Delete does.
    t.api.goToKey('user:1');
    await t.settle();
    expect(await t.api.keyWrites.rename(btoa('other'))).toBeNull();
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual([]);
    expect(t.api.cursorId.peek()).toBe(t.api.items.peek()[0]?.id);
    t.c.dispose();
  });

  it('a renamed key of another type than the type filter stays out of the list', async () => {
    const t = setup({ write: 'allowed' });
    await t.settle();
    t.api.setTypeFilter('string');
    t.api.startScan();
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('user:1'), cursor: '0', ended: 'complete' });
    await t.settle();
    t.api.goToKey('user:1');
    await t.settle();
    // The inspector read the key as a hash: the list scanned strings only.
    expect(await t.api.keyWrites.rename(btoa('user:5'))).toBeNull();
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual([]);
    t.c.dispose();
  });

  it('a page in flight at a Delete does not add the key back; the next action may', async () => {
    const t = setup({ intent: 'scan', write: 'allowed' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('user:1', 'user:2'), cursor: '9', ended: 'keys' });
    await t.settle();
    t.api.scanMore();
    await t.settle();
    t.api.goToKey('user:1');
    await t.settle();
    await t.api.keyWrites.remove();
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual(keys('user:2'));
    t.scans[1]?.resolve({ keys: keys('user:1', 'user:4'), cursor: '7', ended: 'keys' });
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual(keys('user:2', 'user:4'));
    // Another client made the key again: a later action lists it.
    t.api.scanMore();
    await t.settle();
    t.scans[2]?.resolve({ keys: keys('user:1'), cursor: '0', ended: 'complete' });
    await t.settle();
    expect(t.api.scan.peek().keys).toEqual(keys('user:2', 'user:4', 'user:1'));
    t.c.dispose();
  });
});

describe('Set TTL, Rename and Delete from the key list', () => {
  it('a key not on view opens first; its form or its Delete comes once the read is done', async () => {
    const t = setup({ intent: 'scan', write: 'allowed' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('user:1', 'user:2'), cursor: '0', ended: 'complete' });
    await t.settle();
    t.api.keyRequests.request(btoa('user:2'), 'rename');
    // The cursor goes to the key's row, and the key opens as a click opens it.
    expect(t.api.cursorId.peek()).toBe(keyRowId(btoa('user:2')));
    expect(t.api.keyRequests.form.peek()).toBeNull();
    await t.settle();
    expect(t.api.inspector.peek()).toMatchObject({ base64: btoa('user:2'), phase: 'done' });
    expect(t.api.keyRequests.form.peek()).toMatchObject({ kind: 'rename', key: btoa('user:2') });
    t.api.keyRequests.takeForm();
    // The key on view asks at once.
    t.api.keyRequests.request(btoa('user:2'), 'ttl');
    expect(t.api.keyRequests.form.peek()).toMatchObject({ kind: 'ttl', key: btoa('user:2') });
    t.api.keyRequests.request(btoa('user:1'), 'delete');
    await t.settle();
    expect(t.trpc.redisTabs.applyPlan.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ plan: { key: btoa('user:1'), expect: 'hash', type: 'delete' } })
    );
    t.c.dispose();
  });

  it('a tab that may not write says why; a no at the guard asks for nothing', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.api.keyRequests.request(btoa('user:1'), 'delete');
    await t.settle();
    expect(t.toast.error).toHaveBeenCalledWith(
      "Delete is off. This connection's access mode is not known. Reopen the tab to read it again."
    );
    expect(t.trpc.redisTabs.applyPlan.mutate).not.toHaveBeenCalled();
    const guarded = setup({ write: 'allowed', guard: false });
    await guarded.settle();
    guarded.api.goToKey('a');
    await guarded.settle();
    expect(
      guarded.api.edit.stage({ kind: 'hash-delete', field: btoa('f'), before: btoa('v') })
    ).toBeNull();
    guarded.api.keyRequests.request(btoa('b'), 'rename');
    await guarded.settle();
    expect(guarded.api.inspector.peek()).toMatchObject({ base64: btoa('a') });
    expect(guarded.api.keyRequests.form.peek()).toBeNull();
    t.c.dispose();
    guarded.c.dispose();
  });
});

describe('a key action acts on its own key', () => {
  it('a Delete that ends after another key was opened leaves that key on view', async () => {
    const t = setup({ write: 'allowed' });
    await t.settle();
    t.api.goToKey('a');
    await t.settle();
    let done: (value: unknown) => void = () => {};
    t.trpc.redisTabs.applyPlan.mutate.mockImplementationOnce(
      () => new Promise((resolve) => (done = resolve)) as never
    );
    const removing = t.api.keyWrites.remove();
    await t.settle();
    t.api.goToKey('b');
    await t.settle();
    done({ state: 'committed', message: 'The key was deleted.' });
    await removing;
    await t.settle();
    expect(t.api.inspector.peek()).toMatchObject({ base64: btoa('b') });
    t.c.dispose();
  });
});

describe('the band of the key on view', () => {
  /** The band's outcome row now, from the controller's own signals. */
  const outcomeNow = (api: RedisBrowserApi) => {
    const state = api.inspector.peek();
    return state
      ? bandRows({
          state,
          database: 0,
          keyOutcome: api.keyWrites.outcome.peek(),
          draftOutcome: api.edit.outcome.peek(),
          readCount: api.readCount.peek()
        }).outcome
      : null;
  };

  it('a success from setTtl is still visible after its own refresh, and goes on the next read', async () => {
    const t = setup({ write: 'allowed' });
    await t.settle();
    t.api.goToKey('a');
    await t.settle();
    t.trpc.redisTabs.applyPlan.mutate.mockResolvedValueOnce({
      state: 'committed',
      message: 'The TTL was set.'
    });
    expect(await t.api.keyWrites.setTtl('60')).toBeNull();
    // The read the action started has run and answered.
    await t.settle();
    expect(t.api.inspector.peek()?.phase).toBe('done');
    expect(outcomeNow(t.api)).toMatchObject({
      id: 'key',
      tone: 'success',
      text: 'The TTL was set.'
    });
    t.api.refreshInspector();
    await t.settle();
    expect(outcomeNow(t.api)).toBeNull();
    t.c.dispose();
  });

  it('a key too large to read takes Delete; its type goes as expect', async () => {
    const t = setup({ write: 'allowed' });
    t.trpc.redisInspector.read.mutate.mockImplementation(
      async (input: { key: string }) =>
        ({
          state: 'too-large',
          fact: { key: input.key, state: 'ok', type: 'hash', pttl: '-1' },
          observedAt: 1
        }) as never
    );
    await t.settle();
    t.api.goToKey('big');
    await t.settle();
    expect(t.api.inspector.peek()).toMatchObject({ answer: 'too-large', phase: 'done' });
    await t.api.keyWrites.remove();
    expect(t.trpc.redisTabs.applyPlan.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ plan: { key: btoa('big'), expect: 'hash', type: 'delete' } })
    );
    t.c.dispose();
  });

  it('a key whose value read failed takes Delete when its type is known', async () => {
    const t = setup({ write: 'allowed' });
    t.trpc.redisInspector.read.mutate.mockImplementation(
      async (input: { key: string }) =>
        ({
          state: 'error',
          error: 'ERR unknown command',
          fact: { key: input.key, state: 'ok', type: 'MBbloom--', pttl: '-1' },
          observedAt: 1
        }) as never
    );
    await t.settle();
    t.api.goToKey('bloom');
    await t.settle();
    expect(t.api.inspector.peek()).toMatchObject({ answer: 'error', phase: 'done' });
    await t.api.keyWrites.remove();
    expect(t.trpc.redisTabs.applyPlan.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ plan: { key: btoa('bloom'), expect: 'MBbloom--', type: 'delete' } })
    );
    t.c.dispose();
  });

  it('a stage drops the line of a key action; another key drops it too', async () => {
    const t = setup({ write: 'allowed' });
    await t.settle();
    t.api.goToKey('a');
    await t.settle();
    t.trpc.redisTabs.applyPlan.mutate.mockResolvedValueOnce({ state: 'error', message: 'NOPERM' });
    await t.api.keyWrites.persist();
    await t.settle();
    expect(outcomeNow(t.api)).toMatchObject({ tone: 'error', text: 'NOPERM' });
    expect(
      t.api.edit.stage({ kind: 'hash-delete', field: btoa('f'), before: btoa('v') })
    ).toBeNull();
    expect(t.api.keyWrites.outcome.peek()).toBeNull();
    t.api.edit.discard();
    t.trpc.redisTabs.applyPlan.mutate.mockResolvedValueOnce({ state: 'error', message: 'NOPERM' });
    await t.api.keyWrites.persist();
    t.api.goToKey('b');
    await t.settle();
    expect(t.api.keyWrites.outcome.peek()).toBeNull();
    t.c.dispose();
  });
});

describe('the key list selection', () => {
  const ids = (...names: string[]) => keys(...names).map(keyRowId);

  it('a click selects one key, Ctrl adds, Shift takes the range; no modifier click reads a key', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a', 'b', 'c', 'd'), cursor: '9', ended: 'keys' });
    await t.settle();
    const [a, b, c, d] = ids('a', 'b', 'c', 'd');
    t.api.select(a ?? '');
    await t.settle();
    expect(t.api.selection.shown.peek()).toEqual(keys('a'));
    const reads = t.trpc.redisInspector.read.mutate.mock.calls.length;
    t.api.selectKey(c ?? '', 'toggle');
    expect(t.api.selection.shown.peek()).toEqual(keys('a', 'c'));
    expect(t.api.cursorId.peek()).toBe(c);
    t.api.selectKey(b ?? '', 'range');
    expect(t.api.selection.shown.peek()).toEqual(keys('b', 'c'));
    t.api.setCursor(c ?? '');
    t.api.moveCursor('ArrowDown', true);
    expect(t.api.cursorId.peek()).toBe(d);
    expect(t.api.selection.shown.peek()).toEqual(keys('c', 'd'));
    await t.settle();
    // The inspector read the clicked key only.
    expect(t.trpc.redisInspector.read.mutate.mock.calls.length).toBe(reads);
    t.c.dispose();
  });

  it('Shift-click with no selection takes the range from the cursor', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a', 'b', 'c', 'd'), cursor: '9', ended: 'keys' });
    await t.settle();
    const [, b, , d] = ids('a', 'b', 'c', 'd');
    t.api.selection.clear();
    t.api.setCursor(b ?? '');
    t.api.selectKey(d ?? '', 'range');
    expect(t.api.selection.shown.peek()).toEqual(keys('b', 'c', 'd'));
    expect(t.api.cursorId.peek()).toBe(d);
    t.c.dispose();
  });

  it('Select All takes the shown rows; a filter hides a key from the actions, and it counts again', async () => {
    vi.useFakeTimers();
    try {
      const t = setup({ intent: 'scan' });
      await vi.advanceTimersByTimeAsync(0);
      t.scans[0]?.resolve({
        keys: keys('user:1', 'order:2', 'user:3'),
        cursor: '9',
        ended: 'keys'
      });
      await vi.advanceTimersByTimeAsync(0);
      t.api.setFilter('user');
      await vi.advanceTimersByTimeAsync(100);
      t.api.selection.selectAll();
      expect(t.api.selection.shown.peek()).toEqual(keys('user:1', 'user:3'));
      t.api.setFilter('1');
      await vi.advanceTimersByTimeAsync(100);
      expect(t.api.selection.shown.peek()).toEqual(keys('user:1'));
      expect(t.api.selection.selected.peek().size).toBe(2);
      t.api.setFilter('');
      await vi.advanceTimersByTimeAsync(100);
      expect(t.api.selection.shown.peek()).toEqual(keys('user:1', 'user:3'));
      t.c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Scan more keeps the selection; a new scan and a profile edit clear it', async () => {
    const t = setup({ intent: 'scan' });
    await t.settle();
    t.scans[0]?.resolve({ keys: keys('a', 'b'), cursor: '9', ended: 'keys' });
    await t.settle();
    t.api.selection.selectAll();
    t.api.scanMore();
    await t.settle();
    t.scans[1]?.resolve({ keys: keys('c'), cursor: '10', ended: 'keys' });
    await t.settle();
    expect(t.api.selection.shown.peek()).toEqual(keys('a', 'b'));
    t.api.startScan();
    await t.settle();
    expect(t.api.selection.selected.peek().size).toBe(0);
    t.scans[2]?.resolve({ keys: keys('a', 'b'), cursor: '9', ended: 'keys' });
    await t.settle();
    t.api.selection.selectAll();
    expect(t.api.selection.selected.peek().size).toBe(2);
    const first = t.profiles[0];
    if (first) first.configRevision = 2;
    void providerProfilesListQuery.invalidate();
    await t.settle();
    expect(t.api.selection.selected.peek().size).toBe(0);
    t.c.dispose();
  });
});

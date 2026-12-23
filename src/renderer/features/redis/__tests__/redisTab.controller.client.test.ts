import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { RedisBrowserApi } from '@renderer/features/redis/browser/redisBrowser.controller';
import { markRedisIntent } from '@renderer/features/redis/browser/redisBrowserIntents';
import {
  loadRedisTabMembers,
  redisTabController
} from '@renderer/features/redis/redisTab.controller';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The `redis` tab's surface controller: a readable `keys` tab gets one key browser, and a tab
 * parked past the query's gcTime keeps its browser and keys on resume. The browser's controller
 * loads with the first tab shown.
 */

type Page = { keys: string[]; cursor: string; ended: string };

function setup(record: Record<string, unknown>) {
  const tabId = `tab-${Math.random().toString(36).slice(2)}`;
  const scans: { resolve: (page: Page) => void }[] = [];
  const get = vi.fn(async () => ({ id: tabId, ...record }));
  const trpc = {
    tab: { get: { query: get } },
    providerProfiles: {
      list: {
        query: async () => [
          {
            id: 'rd1',
            providerId: 'redis',
            name: 'Sessions',
            color: null,
            sortOrder: 0,
            configRevision: 1,
            availability: 'available'
          }
        ]
      },
      get: {
        query: async () => ({
          providerId: 'redis',
          availability: 'available',
          config: { keySeparator: ':', accessMode: 'read-write' }
        })
      }
    },
    providerCatalog: {
      redisScan: {
        mutate: vi.fn(() => new Promise<Page>((resolve) => scans.push({ resolve })))
      },
      redisScanStop: { mutate: vi.fn(async () => ({ stopped: true })) },
      redisKeyFacts: { mutate: vi.fn(async () => ({ facts: [] })) },
      listPins: { query: async () => [] }
    },
    redisTabs: { updateKeys: { mutate: vi.fn(async () => undefined) } }
  };
  const host = defineController((ctx) => {
    const tabs = ctx.collection({
      source: signal([tabId]),
      keyOf: (id: string) => id,
      controller: redisTabController,
      propsOf: (id: string) => ({ tabId: id, initialActive: true })
    });
    return { tabs };
  });
  markRedisIntent(tabId, { kind: 'scan' });
  const c = createTestController(host, {
    deps: { trpc, toast: {}, passwordPrompt: {} } as never,
    props: undefined as never
  });
  const tabs = c.api.tabs;
  const browser = () => tabs.items.peek()[0]?.api.browser.peek() as RedisBrowserApi | undefined;
  return { c, tabs, tabId, scans, browser, get };
}

const KEYS_TAB = {
  type: 'redis',
  title: 'db0 keys',
  connectionId: 'rd1',
  providerId: 'redis',
  database: '0',
  view: 'keys',
  keys: { pattern: '*', listMode: 'list' }
};

afterEach(() => {
  vi.useRealTimers();
});

describe('the redis tab controller', () => {
  it('the first tab shown loads the members, then builds its browser', async () => {
    const t = setup(KEYS_TAB);
    // The members are a lazy import: a cold transform of the browser's modules can pass the
    // default second under load, so the wait has its own bound.
    await vi.waitFor(() => expect(t.browser()?.database).toBe(0), { timeout: 10_000 });
    t.c.dispose();
  });

  it('a keys tab gets one browser; a console tab gets none', async () => {
    // The members load on real timers. A later tab builds its browser with no load.
    await loadRedisTabMembers();
    vi.useFakeTimers();
    const keysTab = setup(KEYS_TAB);
    await vi.advanceTimersByTimeAsync(50);
    expect(keysTab.browser()?.database).toBe(0);
    keysTab.c.dispose();
    const consoleTab = setup({ ...KEYS_TAB, view: 'console' });
    await vi.advanceTimersByTimeAsync(50);
    expect(consoleTab.browser()).toBeUndefined();
    consoleTab.c.dispose();
  });

  it('a tab parked past gcTime keeps its browser and its keys on resume', async () => {
    await loadRedisTabMembers();
    vi.useFakeTimers();
    const t = setup(KEYS_TAB);
    await vi.advanceTimersByTimeAsync(50);
    t.scans[0]?.resolve({ keys: [btoa('a'), btoa('b')], cursor: '0', ended: 'complete' });
    await vi.advanceTimersByTimeAsync(50);
    const before = t.browser();
    expect(before?.scan.peek().keys.length).toBe(2);
    t.tabs.suspendItem(t.tabId);
    await vi.advanceTimersByTimeAsync(360_000);
    t.tabs.resumeItem(t.tabId);
    expect(t.browser()).toBe(before);
    await vi.advanceTimersByTimeAsync(50);
    expect(t.browser()).toBe(before);
    expect(t.browser()?.scan.peek().keys.length).toBe(2);
    t.c.dispose();
  });
});

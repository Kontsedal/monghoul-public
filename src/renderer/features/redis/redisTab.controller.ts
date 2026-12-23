/**
 * The `redis` tab's surface controller: the tab record behind
 * the once-shown latch, as every tab controller has, and one of the key browser of a readable
 * `keys` tab (`redisBrowser.controller.ts`) or the console of a readable `console` tab
 * (`redisConsole.controller.ts`).
 *
 * The browser's and the console's controllers load with the first Redis tab shown
 * (`loadRedisTabMembers`), so the boot does not read them. With the inspector, the edits and the
 * console's result logic they took 95 KB off `root.js` (`.wiki/decisions/boot-critical-path.md`).
 */
import {
  type CtrlApi,
  computed,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { isRedisDatabaseIndex, type RedisTab } from '@shared/providers/redis/redisTab';
import type { RedisBrowserApi, redisBrowserController } from './browser/redisBrowser.controller';
import type { RedisConsoleApi, redisConsoleController } from './console/redisConsole.controller';

/** The controllers a Redis tab builds, from the module that loads with the first tab shown. */
export interface RedisTabMembers {
  browser: typeof redisBrowserController;
  console: typeof redisConsoleController;
}

/** The members once loaded, so a later tab builds its own at once. */
let loadedMembers: RedisTabMembers | null = null;

/** The load that runs now, so two tabs import the modules once. */
let loadingMembers: Promise<RedisTabMembers> | null = null;

/**
 * Loads the browser's and the console's controllers once. A failed load is not kept, so the next
 * call tries again, as the Cluster Monitor's `loadAdapter` does.
 */
export function loadRedisTabMembers(): Promise<RedisTabMembers> {
  if (loadedMembers) return Promise.resolve(loadedMembers);
  if (loadingMembers) return loadingMembers;
  const load = Promise.all([
    import('./browser/redisBrowser.controller'),
    import('./console/redisConsole.controller')
  ])
    .then(([browser, console]): RedisTabMembers => {
      loadedMembers = {
        browser: browser.redisBrowserController,
        console: console.redisConsoleController
      };
      return loadedMembers;
    })
    .finally(() => {
      loadingMembers = null;
    });
  loadingMembers = load;
  return load;
}

export interface RedisTabControllerProps {
  tabId: string;
  /** `isActive` as of the first render, for the once-shown latch. Both roots pass it. */
  initialActive: boolean;
}

export const redisTabController = defineController((ctx, props: RedisTabControllerProps) => {
  const { tabId } = props;
  const hasBeenActive = signal(props.initialActive);
  const sub = createQuery(ctx, tabGetQuery, {
    key: (): [string] => [tabId],
    enabled: () => hasBeenActive.value
  });
  /**
   * The last record read. A tab parked past the query's gcTime gets a new entry with no data on
   * resume; the last record keeps the browser and its keys until the fetch lands.
   */
  let last: RedisTab | undefined;
  const tab = computed(() => {
    const data = sub.data.value;
    if (data === undefined) return last;
    last = data.type === 'redis' ? (data as RedisTab) : undefined;
    return last;
  });

  /**
   * The members' controllers, or null while they load. The load starts when the tab is first
   * shown, with the record's fetch, so the two overlap.
   */
  const members = signal<RedisTabMembers | null>(loadedMembers);
  /** Why the members did not load, or null. The view shows it with a Retry (`retryLoad`). */
  const loadError = signal<string | null>(null);
  const loadTries = signal(0);
  ctx.effect(() => {
    loadTries.value;
    if (!hasBeenActive.value || members.peek() !== null) return;
    let live = true;
    loadRedisTabMembers().then(
      (loaded) => {
        if (live) members.set(loaded);
      },
      (error: unknown) => {
        if (!live) return;
        const reason = error instanceof Error ? error.message : String(error);
        loadError.set(`The Redis tab did not load: ${reason}`);
      }
    );
    return () => {
      live = false;
    };
  });

  /** The key browser of the tab's database: one, kept while the profile and database stay. */
  const browserSource = computed(() => {
    const record = tab.value;
    const loaded = members.value;
    if (!loaded || !record || record.unavailable || record.view !== 'keys') return [];
    if (!isRedisDatabaseIndex(record.database)) return [];
    return [
      {
        key: `${record.connectionId}|${record.database}`,
        controller: loaded.browser,
        connectionId: record.connectionId,
        database: Number(record.database),
        keys: record.keys
      }
    ];
  });
  const browsers = ctx.collection({
    source: browserSource,
    keyOf: (entry) => entry.key,
    factory: (entry) => ({
      controller: entry.controller,
      props: {
        tabId,
        connectionId: entry.connectionId,
        database: entry.database,
        keys: entry.keys
      }
    })
  });

  /** The console of a readable `console` tab: one, kept while the tab stays a console. */
  const consoleSource = computed(() => {
    const record = tab.value;
    const loaded = members.value;
    if (!loaded || !record || record.unavailable || record.view !== 'console' || !record.console) {
      return [];
    }
    return [{ key: tabId, controller: loaded.console }];
  });
  const consoles = ctx.collection({
    source: consoleSource,
    keyOf: (entry) => entry.key,
    factory: (entry) => ({ controller: entry.controller, props: { tabId, record: tab } })
  });

  return {
    tab,
    isLoading: sub.isLoading,
    loadError,
    browser: computed<RedisBrowserApi | undefined>(() => browsers.items.value[0]?.api),
    console: computed<RedisConsoleApi | undefined>(() => consoles.items.value[0]?.api),
    /** Latch the once-shown gate. Pushed by the view when its `isActive` turns true. */
    setActive(active: boolean): void {
      if (active) hasBeenActive.set(true);
    },
    /** Load the members again after a failed load. */
    retryLoad(): void {
      loadError.set(null);
      loadTries.set(loadTries.peek() + 1);
    }
  };
});

export type RedisTabApi = CtrlApi<typeof redisTabController>;

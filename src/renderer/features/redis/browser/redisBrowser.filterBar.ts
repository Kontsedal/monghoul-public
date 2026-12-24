/**
 * The key browser's filter bar: the pattern and the type as typed, the reasons they name no filter,
 * the list mode and the separator. A new scan reads the text after `check`; the row saves the
 * filters of the last scan, never unsent text.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { ProfileView } from '@shared/providers/mongodb/mongoProfileInput';
import { isRedisTabSeparator } from '@shared/providers/redis/redisLimits';
import type { RedisKeyListMode, RedisKeysState } from '@shared/providers/redis/redisTab';
import { patternProblem, typeProblem } from './redisBrowser.scan';
import type { RedisScanFilters } from './redisBrowser.scanRun';

export function createRedisFilterBar(
  ctx: Ctx,
  args: {
    tabId: string;
    connectionId: string;
    database: number;
    /** The filter bar the row saved, as the tab opened. */
    keys: RedisKeysState | undefined;
    /** The profile's record, for its own separator. */
    profile: ReadSignal<ProfileView | undefined>;
    /** The pattern and the type of the last new scan. */
    scanned(): RedisScanFilters;
    closeGroups(): void;
  }
) {
  const { tabId, connectionId, database, profile } = args;
  const pattern = signal(args.keys?.pattern ?? '*');
  const typeFilter = signal(args.keys?.typeFilter ?? '');
  const patternError = signal<string | null>(null);
  const typeError = signal<string | null>(null);
  const listMode = signal<RedisKeyListMode>(args.keys?.listMode ?? 'list');
  const chosenSeparator = signal(args.keys?.separator);
  // The profile's separator (`redisConfig.keySeparator`), unless the tab picked another.
  const separator = computed(() => {
    const record = profile.value;
    const own =
      record?.providerId === 'redis' && record.availability === 'available'
        ? record.config.keySeparator
        : '';
    return chosenSeparator.value ?? own;
  });

  /** The filters as typed, or why they name none. */
  const unsent = () => {
    const problem = patternProblem(pattern.peek()) ?? typeProblem(typeFilter.peek());
    return problem ? { problem } : { pattern: pattern.peek(), type: typeFilter.peek() };
  };

  /** Shows what is wrong with the typed filters; true when nothing is. */
  function check(): boolean {
    const problem = patternProblem(pattern.peek());
    const typeIssue = typeProblem(typeFilter.peek());
    patternError.set(problem);
    typeError.set(typeIssue);
    return !(problem || typeIssue);
  }

  /** The filter bar is saved at each new scan and mode change; keys never are. */
  function save(): void {
    const { pattern: scannedPattern, type } = args.scanned();
    const chosen = chosenSeparator.peek();
    void ctx.deps.trpc.redisTabs.updateKeys
      .mutate({
        tabId,
        keys: {
          pattern: scannedPattern,
          ...(type ? { typeFilter: type } : {}),
          listMode: listMode.peek(),
          ...(isRedisTabSeparator(chosen) ? { separator: chosen } : {})
        }
      })
      .catch(() => {});
  }

  return {
    pattern,
    typeFilter,
    patternError,
    typeError,
    listMode,
    separator,
    unsent,
    check,
    save,
    setPattern(text: string): void {
      pattern.set(text);
      if (patternError.peek() !== null) patternError.set(patternProblem(text));
    },
    setTypeFilter(type: string): void {
      typeFilter.set(type);
      if (typeError.peek() !== null) typeError.set(typeProblem(type));
    },
    exportKeys(): void {
      const problem = patternProblem(pattern.peek());
      const typeIssue = typeProblem(typeFilter.peek());
      if (problem !== null || typeIssue !== null) {
        patternError.set(problem);
        typeError.set(typeIssue);
        return;
      }
      ctx.deps.modals.openRegistry('export-collection', {
        connectionId,
        dbName: String(database),
        collectionName: `db${database}`,
        redis: { database, pattern: pattern.peek(), type: typeFilter.peek(), source: 'tab' }
      });
    },
    setListMode(mode: RedisKeyListMode): void {
      if (mode === listMode.peek()) return;
      listMode.set(mode);
      save();
    },
    setSeparator(next: string): void {
      if (next === separator.peek()) return;
      chosenSeparator.set(next);
      args.closeGroups();
      save();
    }
  };
}

/**
 * Root-wide query defaults, because olas's built-ins differ from what this app needs:
 *
 * | option                | olas built-in | this app |
 * |-----------------------|---------------|----------|
 * | staleTime             | 0             | 5 min    |
 * | retry                 | 0             | 1        |
 * | refetchOnWindowFocus  | false         | false    |
 *
 * Getting this wrong gives no type error, just a slow app that refetches on every subscribe.
 * `refetchOnWindowFocus` is stated although it matches, so an upgrade cannot change it silently.
 * `RootOptions.defaultQueryOptions` needs `@kontsedal/olas-core` >= 0.3.0.
 */
import type { QueryDefaults } from '@kontsedal/olas-core';

export const QUERY_DEFAULTS: QueryDefaults = {
  staleTime: 5 * 60 * 1000,
  retry: 1,
  refetchOnWindowFocus: false,
  /**
   * The retry backoff is dropped under Vitest, not the retry. With no `retryDelay`, olas waits
   * `Math.min(1000 * 2 ** attempt, 30_000)`, so a query that fails once costs a real second, which
   * parks a bridge test in `root.waitForIdle()`. The number of attempts is unchanged.
   * `import.meta.env.MODE` is `'test'` only under Vitest. A test that takes about a second usually
   * has a failing query in its tree, often a fixture gap.
   */
  ...(import.meta.env.MODE === 'test' ? { retryDelay: 0 } : {})
};

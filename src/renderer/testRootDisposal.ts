import { afterEach, vi } from 'vitest';

/**
 * One live olas root at a time, as in production. Loaded by `vitest.config.ts` only. Olas 1.x
 * refuses an unbound query operation (`someQuery.invalidate()`, `.peek()`) once two live roots
 * touched the query, so every root built through `createRoot` or `createTestController` is tracked
 * and disposed after the test, after Testing Library unmounts. `dispose()` is idempotent. The
 * operations stay bound to their root (`data/queries/rootQueries.ts`);
 * `OLAS_TEST_ROOT_DISPOSAL=off` turns this off. The client-integration suite does not load it: its
 * harness root lives from `beforeAll` to `afterAll`.
 */
const { liveRoots, track } = vi.hoisted(() => {
  const enabled = process.env['OLAS_TEST_ROOT_DISPOSAL'] !== 'off';
  const liveRoots = new Set<{ dispose(): void }>();
  const track = <T extends { dispose(): void }>(root: T): T => {
    if (enabled) liveRoots.add(root);
    return root;
  };
  return { liveRoots, track };
});

vi.mock('@kontsedal/olas-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@kontsedal/olas-core')>();
  const createRoot: typeof actual.createRoot = (...args) => track(actual.createRoot(...args));
  return { ...actual, createRoot };
});

vi.mock('@kontsedal/olas-core/testing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@kontsedal/olas-core/testing')>();
  const createTestController: typeof actual.createTestController = (...args) =>
    track(actual.createTestController(...args));
  return { ...actual, createTestController };
});

afterEach(() => {
  for (const root of liveRoots) root.dispose();
  liveRoots.clear();
});

/**
 * `firstFreshValue()` against a real olas root: the one-shot seed that the Atlas API-keys and
 * role modals use to copy server data into a form once.
 *
 * Olas 1.x marks an entry with no subscriber stale on `invalidate()` without refetching it, and
 * `firstValue()` then answers from the stale cache, so a modal opened after an unwatched
 * invalidate would seed its form from the old value. The first case pins that library behavior,
 * so a change to it shows up here; the second proves the seed waits for the refetch; the third
 * proves a fresh entry costs no extra round trip.
 */
import {
  createQuery,
  createRoot,
  defineController,
  defineQuery,
  queryEngine
} from '@kontsedal/olas-core';
import { firstFreshValue } from '@renderer/data/queries/firstFreshValue';
import { afterEach, describe, expect, it, vi } from 'vitest';

const probeQuery = defineQuery({
  id: 'test.firstFreshValue',
  key: (id: string) => [id],
  fetcher: ({ deps }, id: string) => (deps as unknown as ProbeDeps).read(id)
});

type ProbeDeps = { read: (id: string) => Promise<string> };

const modal = defineController((ctx, props: { seedWith: 'firstValue' | 'firstFreshValue' }) => {
  const entry = createQuery(ctx, probeQuery, () => ['k'] as [string]);
  const seeded = props.seedWith === 'firstValue' ? entry.firstValue() : firstFreshValue(entry);
  return { seeded };
});

const host = defineController((ctx) => ({
  open: (seedWith: 'firstValue' | 'firstFreshValue') => ctx.attach(modal, { seedWith })
}));

let disposeRoot: (() => void) | null = null;

afterEach(() => {
  disposeRoot?.();
  disposeRoot = null;
});

function setup() {
  const box = { value: 'v1' };
  // A few milliseconds, as over the wire: an instant fake lands the refetch before `firstValue()`
  // reads the entry and hides the stale answer.
  const read = vi.fn(
    () => new Promise<string>((resolve) => setTimeout(() => resolve(box.value), 5))
  );
  const root = createRoot(host, {
    deps: { read } as never,
    queries: queryEngine({ defaults: { staleTime: 60_000 } })
  });
  disposeRoot = () => root.dispose();
  return { root, box, read };
}

/** Open the modal once and close it, so the entry stays cached with no subscriber. */
async function warm(root: ReturnType<typeof setup>['root'], read: ReturnType<typeof vi.fn>) {
  const first = root.api.open('firstFreshValue');
  expect(await first.api.seeded).toBe('v1');
  // A cold open waits for the fetch the subscription started; it sends no second request.
  expect(read).toHaveBeenCalledTimes(1);
  first.dispose();
}

describe('firstFreshValue', () => {
  it('olas 1.x: firstValue() answers from the stale cache after an unwatched invalidate', async () => {
    const { root, box, read } = setup();
    await warm(root, read);
    box.value = 'v2';
    await probeQuery.invalidate('k');

    const reopened = root.api.open('firstValue');
    expect(await reopened.api.seeded).toBe('v1');
    reopened.dispose();
  });

  it('waits for the refetch when the entry is stale', async () => {
    const { root, box, read } = setup();
    await warm(root, read);
    box.value = 'v2';
    await probeQuery.invalidate('k');

    const reopened = root.api.open('firstFreshValue');
    expect(await reopened.api.seeded).toBe('v2');
    // One fetch for the stale reopen: the one the new subscription started.
    expect(read).toHaveBeenCalledTimes(2);
    reopened.dispose();
  });

  it('answers from the cache, with no extra fetch, when the entry is fresh', async () => {
    const { root, read } = setup();
    await warm(root, read);
    const fetches = read.mock.calls.length;

    const reopened = root.api.open('firstFreshValue');
    expect(await reopened.api.seeded).toBe('v1');
    expect(read.mock.calls.length).toBe(fetches);
    reopened.dispose();
  });
});

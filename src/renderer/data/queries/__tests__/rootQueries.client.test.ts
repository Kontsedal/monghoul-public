/**
 * `bindFor()` picks the root a tRPC client belongs to, so query operations keep working when two
 * roots share a realm (olas 1.x refuses an unbound operation there). A client no root registered
 * falls back to the query's own helpers, and a handle whose root closed acts as if it had no root
 * instead of throwing from a dispose flush.
 */
import { createRoot, defineController, defineQuery, queryEngine } from '@kontsedal/olas-core';
import { bindFor, registerRootQueries } from '@renderer/data/queries/rootQueries';
import type { TrpcClient } from '@renderer/platform/deps';
import { afterEach, describe, expect, it } from 'vitest';

const countQuery = defineQuery({
  id: 'test.rootQueries',
  key: (id: string) => [id],
  fetcher: async () => 0
});

const empty = defineController(() => ({}));

const roots: Array<{ dispose(): void }> = [];

afterEach(() => {
  for (const root of roots.splice(0)) root.dispose();
});

function rootWithClient() {
  const trpc = {} as TrpcClient;
  const root = createRoot(empty, { deps: {} as never, queries: queryEngine() });
  roots.push(root);
  registerRootQueries(trpc, root);
  return { trpc, root };
}

describe('bindFor', () => {
  it('writes and reads through the root its client belongs to, with two roots alive', () => {
    const main = rootWithClient();
    const detached = rootWithClient();

    bindFor(main.trpc, countQuery).replace('k', 1);
    bindFor(detached.trpc, countQuery).replace('k', 2);

    expect(bindFor(main.trpc, countQuery).peek('k')).toBe(1);
    expect(bindFor(detached.trpc, countQuery).peek('k')).toBe(2);
    expect(main.root.bindQuery(countQuery).peek('k')).toBe(1);
  });

  it("falls back to the query's own helpers for a client no root registered", () => {
    const only = createRoot(empty, { deps: {} as never, queries: queryEngine() });
    roots.push(only);
    only.bindQuery(countQuery).replace('k', 7);

    expect(bindFor({} as TrpcClient, countQuery).peek('k')).toBe(7);
  });

  it('hands out one handle per root and query', () => {
    const main = rootWithClient();
    expect(bindFor(main.trpc, countQuery)).toBe(bindFor(main.trpc, countQuery));
  });

  it('does nothing, without throwing, once its root is closed', async () => {
    const main = rootWithClient();
    const handle = bindFor(main.trpc, countQuery);
    handle.replace('k', 1);
    main.root.dispose();

    expect(handle.peek('k')).toBeUndefined();
    expect(() => handle.write('k', () => 2)).not.toThrow();
    await expect(handle.invalidate('k')).resolves.toBeUndefined();
    expect(bindFor(main.trpc, countQuery).peek('k')).toBeUndefined();
    await expect(handle.prefetch('k')).rejects.toThrow('root disposal');
  });

  it('binds lazily, so a root closed before first use still answers safely', () => {
    const main = rootWithClient();
    main.root.dispose();
    expect(bindFor(main.trpc, countQuery).peek('k')).toBeUndefined();
  });

  it('refuses a second live root on one client, and accepts one once the first is gone', () => {
    const main = rootWithClient();
    const next = createRoot(empty, { deps: {} as never, queries: queryEngine() });
    roots.push(next);

    expect(() => registerRootQueries(main.trpc, next)).toThrow(/already belongs to a live/);

    main.root.dispose();
    registerRootQueries(main.trpc, next);
    next.bindQuery(countQuery).replace('k', 3);
    expect(bindFor(main.trpc, countQuery).peek('k')).toBe(3);
  });
});

import { defineQuery } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createSqlListingMember } from '@renderer/features/sidebar/providerTrees/sidebar.sqlListing';
import { describe, expect, it, vi } from 'vitest';

/**
 * A SQL listing's refresh: a refresh the user asked for asks for a missing password; a quiet one,
 * the palette's Refresh all open connections or the re-list after DDL, shows the "Password
 * needed" problem instead, so several open trees never open several prompts at once.
 */

const query = defineQuery({
  id: 'test.sqlListing',
  key: (request: { id: string }, pages: number) => [request.id, pages],
  fetcher: async () => ({
    items: [] as { id: string }[],
    hasMore: false,
    coverage: 'complete' as const,
    listedAt: 1
  })
});

function setup() {
  const askPassword = vi.fn(async () => false);
  const refreshPage = vi.fn(async () => {
    throw new Error('PASSWORD_REQUIRED');
  });
  const member = createSqlListingMember({ query, refreshPage } as never);
  const c = createTestController(member, {
    deps: { trpc: {} } as never,
    props: { rowId: 'connection:pg1', request: { id: 'pg1' }, askPassword } as never
  });
  return { api: c.api, askPassword, refreshPage };
}

/**
 * A listing over a fake cache: `server` holds what the server lists, a server page copies it into
 * the cache, and a cached read waits for `releaseRead` while `holdReads` is set.
 */
function cacheSetup() {
  const server = { rows: ['shop', 'archive'] };
  const cache = { rows: ['shop', 'archive'] };
  const hold = { reads: false };
  let releaseRead: () => void = () => {};
  const reads = vi.fn(async () => {
    if (hold.reads) {
      await new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
    }
    return {
      items: cache.rows.map((id) => ({ id })),
      hasMore: false,
      coverage: 'complete' as const,
      listedAt: 1
    };
  });
  const cachedQuery = defineQuery({
    id: `test.sqlListing.cache.${Math.random()}`,
    key: (request: { id: string }, pages: number) => [request.id, pages],
    fetcher: reads
  });
  /** The held pages, oldest first. */
  const heldPages: Array<() => void> = [];
  const pages = { hold: false };
  const refreshPage = vi.fn(async () => {
    if (pages.hold) {
      await new Promise<void>((resolve) => {
        heldPages.push(resolve);
      });
    }
    cache.rows = [...server.rows];
    return { items: [], nextToken: null };
  });
  const member = createSqlListingMember({ query: cachedQuery, refreshPage } as never);
  const c = createTestController(member, {
    deps: { trpc: {} } as never,
    props: { rowId: 'connection:pg1', request: { id: 'pg1' } } as never
  });
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const shown = () => c.api.view.peek().listing?.items.map((row) => (row as { id: string }).id);
  return {
    c,
    api: c.api,
    server,
    hold,
    pages,
    reads,
    refreshPage,
    settle,
    shown,
    releaseRead: () => releaseRead(),
    releasePage: () => heldPages.shift()?.()
  };
}

describe("a SQL listing refresh ends when its rows show the server's listing (2.2.0)", () => {
  it('a refresh resolves after the cached read that shows the new rows', async () => {
    const h = cacheSetup();
    await h.settle();
    expect(h.shown()).toEqual(['shop', 'archive']);
    h.server.rows = ['shop'];
    h.hold.reads = true;
    let ended = false;
    const running = h.api.refresh().then(() => {
      ended = true;
    });
    await vi.waitFor(() => expect(h.reads).toHaveBeenCalledTimes(2));
    await h.settle();
    // The page is in the cache, and the cached read has not answered: the refresh goes on.
    expect(ended).toBe(false);
    h.releaseRead();
    await running;
    // No wait after the refresh: Refresh All's next level reads this listing at once.
    expect(h.shown()).toEqual(['shop']);
    h.c.dispose();
  });

  it('a refresh a newer one replaced returns early, with no cached read of its own', async () => {
    const h = cacheSetup();
    await h.settle();
    h.pages.hold = true;
    const older = h.api.refresh();
    await Promise.resolve();
    const newer = h.api.refresh();
    await Promise.resolve();
    const before = h.reads.mock.calls.length;
    h.releasePage();
    await older;
    expect(h.reads.mock.calls.length).toBe(before);
    h.releasePage();
    await newer;
    expect(h.reads.mock.calls.length).toBe(before + 1);
    h.c.dispose();
  });

  it('a refresh of a member disposed while its page waits returns, with no cached read', async () => {
    const h = cacheSetup();
    await h.settle();
    h.pages.hold = true;
    const running = h.api.refresh();
    await Promise.resolve();
    const before = h.reads.mock.calls.length;
    h.c.dispose();
    h.releasePage();
    await running;
    expect(h.reads.mock.calls.length).toBe(before);
  });

  it('a refresh of a member disposed while its cached read waits still ends', async () => {
    const h = cacheSetup();
    await h.settle();
    h.hold.reads = true;
    const running = h.api.refresh();
    await vi.waitFor(() => expect(h.refreshPage).toHaveBeenCalledTimes(1));
    await h.settle();
    h.c.dispose();
    h.releaseRead();
    await expect(running).resolves.toBeUndefined();
  });
});

describe('a SQL listing refresh and a missing password (2.1.0)', () => {
  it('a refresh the user asked for asks for the password', async () => {
    const h = setup();
    await h.api.refresh();
    expect(h.askPassword).toHaveBeenCalledTimes(1);
  });

  it('a quiet refresh asks nothing and shows Password needed', async () => {
    const h = setup();
    await h.api.refresh(true);
    expect(h.askPassword).not.toHaveBeenCalled();
    expect(h.api.view.peek().problem?.kind).toBe('password');
  });
});

/**
 * Two app roots in one realm, each with its own tRPC client: the shape of a second window or a
 * restart in the client-integration suite.
 *
 * Olas 1.x refuses a query's own helpers once two live roots have touched the query, so every
 * operation the app runs is bound to its root through `bindFor(trpc, query)`. These cases drive the
 * REAL server-push handlers on both roots and check that each push lands in its own root's cache
 * only, with no "ambiguous across multiple roots" error anywhere.
 */

import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { createAppRoot } from '@renderer/root';
import type { Tab } from '@shared/types';
import { createFakeDeps } from '@tests/helpers/client/fakeDeps';
import { createFakeTrpc, type FakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { afterEach, describe, expect, it } from 'vitest';

const roots: Array<{ dispose(): void }> = [];

afterEach(() => {
  for (const root of roots.splice(0)) root.dispose();
});

function appRoot(): FakeTrpc {
  const trpc = createFakeTrpc();
  const root = createAppRoot({ ...createFakeDeps().deps, trpc: trpc.client });
  roots.push(root);
  root.api.ensureServerPush();
  trpc.subscription.onStarted?.();
  return trpc;
}

function markdownTab(id: string): Tab {
  return { id, type: 'markdown', title: id, content: `# ${id}` } as unknown as Tab;
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

describe('two app roots in one realm', () => {
  it('lands each pushed tab in its own root only', async () => {
    const main = appRoot();
    const second = appRoot();

    main.push('workspace:tab-added', { tab: markdownTab('t-main'), panelId: 'p1' });
    second.push('workspace:tab-added', { tab: markdownTab('t-second'), panelId: 'p1' });
    await flush();

    expect(bindFor(main.client, tabGetQuery).peek('t-main')?.id).toBe('t-main');
    expect(bindFor(main.client, tabGetQuery).peek('t-second')).toBeUndefined();
    expect(bindFor(second.client, tabGetQuery).peek('t-second')?.id).toBe('t-second');
    expect(bindFor(second.client, tabGetQuery).peek('t-main')).toBeUndefined();
  });

  it('keeps an update in its own root', async () => {
    const main = appRoot();
    const second = appRoot();
    for (const root of [main, second]) {
      root.push('workspace:tab-added', { tab: markdownTab('shared-id'), panelId: 'p1' });
    }
    await flush();

    // A tab-updated push on one root patches that root's record only.
    main.push('workspace:tab-updated', { tabId: 'shared-id', changes: { title: 'renamed' } });
    await flush();

    expect(bindFor(main.client, tabGetQuery).peek('shared-id')?.title).toBe('renamed');
    expect(bindFor(second.client, tabGetQuery).peek('shared-id')?.title).toBe('shared-id');
  });

  it('refetches only the root whose client heard the invalidation', async () => {
    const main = appRoot();
    const second = appRoot();
    await flush();
    const shellReads = (root: FakeTrpc) =>
      root.calls.filter((call) => call.path === 'workspace.getShell').length;
    const mainBefore = shellReads(main);
    const secondBefore = shellReads(second);

    main.push('workspace:invalidate');
    await flush();

    expect(shellReads(main)).toBe(mainBefore + 1);
    expect(shellReads(second)).toBe(secondBefore);
  });

  it("refuses a second app root on a live root's client, and tears the refused root down", async () => {
    const main = appRoot();
    expect(() => createAppRoot({ ...createFakeDeps().deps, trpc: main.client })).toThrow(
      /already belongs to a live/
    );

    // The refused root is gone, so the query's own helpers are not left ambiguous: a push on
    // the surviving root still lands, with no "ambiguous across multiple roots" error.
    main.push('workspace:tab-added', { tab: markdownTab('t-after'), panelId: 'p1' });
    await flush();
    expect(bindFor(main.client, tabGetQuery).peek('t-after')?.id).toBe('t-after');
  });
});

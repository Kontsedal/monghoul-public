/**
 * A server push that lands while an optimistic tab write is still pending.
 *
 * Olas 1.1 changed what a rollback restores: a canonical `write` made while an optimistic
 * `setData` is live is re-applied to the rollback baseline, so the rollback undoes the guess and
 * keeps the write. Olas 0.8 moved every live snapshot's baseline to the value after the write,
 * guess included, so its rollback kept the push but left the failed close in place
 * (`['t2', 't3']`). These cases drive the real `removeTabOptimistically`,
 * `removeTabsOptimistically` and `workspace:tab-added` push handler on one app root.
 */
import { bindFor } from '@renderer/data/queries/rootQueries';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { removeTabOptimistically, removeTabsOptimistically } from '@renderer/data/writes/tabs';
import { createAppRoot } from '@renderer/root';
import type { Tab, WorkspaceShell } from '@shared/types';
import { createFakeDeps } from '@tests/helpers/client/fakeDeps';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { afterEach, describe, expect, it } from 'vitest';

const roots: Array<{ dispose(): void }> = [];

afterEach(() => {
  for (const root of roots.splice(0)) root.dispose();
});

function markdown(id: string): Tab {
  return { id, type: 'markdown', title: id, content: `# ${id}` } as unknown as Tab;
}

function shell(tabIds: string[]): WorkspaceShell {
  return {
    version: 1,
    activePanelId: 'p1',
    windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
    panels: { p1: { id: 'p1', tabIds, activeTabId: tabIds[0] } },
    tabMeta: Object.fromEntries(tabIds.map((id) => [id, { type: 'markdown', title: id }]))
  } as unknown as WorkspaceShell;
}

async function setup() {
  const trpc = createFakeTrpc();
  trpc.answers.set('workspace.getShell', shell(['t1', 't2']));
  trpc.answers.set('tab.get', (input: { id: string }) => markdown(input.id));
  let settleRemove: { resolve: () => void; reject: (err: Error) => void } | null = null;
  trpc.answers.set(
    'tab.remove',
    () =>
      new Promise<void>((resolve, reject) => {
        settleRemove = { resolve, reject };
      })
  );
  const root = createAppRoot({ ...createFakeDeps().deps, trpc: trpc.client });
  roots.push(root);
  root.api.ensureServerPush();
  trpc.subscription.onStarted?.();
  await root.waitForIdle();
  const tabIds = () => bindFor(trpc.client, getShellQuery).peek()?.panels['p1']?.tabIds;
  const remove = () => {
    if (!settleRemove) throw new Error('tab.remove was not called');
    return settleRemove;
  };
  return { trpc, tabIds, remove };
}

describe('a push during a pending optimistic close', () => {
  it('survives the rollback when the close fails', async () => {
    const { trpc, tabIds, remove } = await setup();
    expect(tabIds()).toEqual(['t1', 't2']);

    const closing = removeTabOptimistically(trpc.client, { id: 't1' });
    expect(tabIds()).toEqual(['t2']);

    trpc.push('workspace:tab-added', { tab: markdown('t3'), panelId: 'p1' });
    expect(tabIds()).toEqual(['t2', 't3']);

    remove().reject(new Error('workspace database is locked'));
    await closing;

    // The close is undone and the pushed tab is still there.
    expect(tabIds()).toEqual(['t1', 't2', 't3']);
  });

  it('keeps both changes when the close succeeds', async () => {
    const { trpc, tabIds, remove } = await setup();

    const closing = removeTabOptimistically(trpc.client, { id: 't1' });
    trpc.push('workspace:tab-added', { tab: markdown('t3'), panelId: 'p1' });
    remove().resolve();
    await closing;

    expect(tabIds()).toEqual(['t2', 't3']);
  });
});

describe('a partial failure in a batch close', () => {
  it('refetches and ends on the server answer, not on the guess', async () => {
    const trpc = createFakeTrpc();
    let serverShell = shell(['t1', 't2', 't3']);
    trpc.answers.set('workspace.getShell', () => serverShell);
    trpc.answers.set('tab.get', (input: { id: string }) => markdown(input.id));
    trpc.answers.set('tab.remove', async (input: { id: string }) => {
      if (input.id === 't1') throw new Error('t1 is locked');
    });
    const root = createAppRoot({ ...createFakeDeps().deps, trpc: trpc.client });
    roots.push(root);
    await root.waitForIdle();
    const tabIds = () => bindFor(trpc.client, getShellQuery).peek()?.panels['p1']?.tabIds;

    // The sidecar closes t2 and refuses t1, so its shell keeps t1 and t3.
    serverShell = shell(['t1', 't3']);
    await removeTabsOptimistically(trpc.client, ['t1', 't2']);
    await root.waitForIdle();

    expect(tabIds()).toEqual(['t1', 't3']);
  });
});

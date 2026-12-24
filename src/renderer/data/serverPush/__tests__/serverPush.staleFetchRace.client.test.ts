/**
 * One race, in two caches, on the REAL cache machinery, so none of it is in
 * `serverPush.controller.client.test.ts`: that file spies every query handle and asserts which cache call
 * a push makes, not what the cache then holds.
 *
 * A canonical `write` does not supersede a request already in flight (olas bumps the entry's fetch
 * id in `applyHydration` and `cancel`, not in `setData` or `write`). So a `tab.get` issued BEFORE
 * the query ran can answer after `tab:execute-complete` has installed the result, and overwrite it.
 * The response is resultless through no fault of its own: `workspaceRepository.rowToTab` reads the
 * joined `tab_results` row and emits `result` unconditionally, so a tab with no row yet answers
 * `result: undefined`. The visible shape is a populated result grid going empty on its own. A cold,
 * serial runner is what lets a `tab.get` outlive an execution.
 *
 * The structure cache has it too, and there it is worse. `writeShell` is the same canonical
 * `write`, and `workspace.getShell` has one key with the root permanently subscribed, so a
 * reconnect's `invalidateAll()`, a tab restore or the MCP cascade can each leave a request
 * outstanding for any push to race. A stale answer there rewrites the workspace: the tab you just
 * opened is gone, a split you just made is undone, a panel you closed is back.
 */
import { createQuery, createRoot, defineController, queryEngine } from '@kontsedal/olas-core';
import { QUERY_DEFAULTS } from '@renderer/data/queries/defaults';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { getShellQuery, writeShell } from '@renderer/data/queries/workspace';
import { serverPushController } from '@renderer/data/serverPush/serverPush.controller';
import { createAppEvents } from '@renderer/platform/events';
import type { QueryTab, Tab, WorkspaceShell } from '@shared/types';
import { createFakeDeps, type FakeDeps } from '@tests/helpers/client/fakeDeps';
import { createFakeTrpc, type FakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { afterEach, beforeEach, expect, it } from 'vitest';

const TAB_ID = 'tab-1';

/** What the sidecar answers for a tab whose `tab_results` row does not exist yet. */
const RESULTLESS = {
  id: TAB_ID,
  type: 'query',
  title: 'orders',
  order: 0,
  active: false,
  connectionId: 'c1',
  dbName: 'shop',
  code: "db.collection('orders').find({})",
  result: undefined
} as unknown as QueryTab;

/** The post-write body `setTabResult` reads back and broadcasts. */
const EXECUTED = {
  ...RESULTLESS,
  result: { value: [{ _id: 1 }, { _id: 2 }], executing: false, executedAt: '2026-08-19T00:00:00Z' }
} as unknown as QueryTab;

/**
 * One root holding both halves, because they have to share a cache the way a window does:
 * the push listener, and a subscriber whose acquire puts a `tab.get` in flight. A bare
 * `createAppRoot` will not do — nothing in it reads `tabGetQuery`, so the query has no
 * client bound and every handle call is a no-op.
 */
const harness = defineController((ctx) => {
  ctx.child(serverPushController, undefined);
  return {
    tab: createQuery(ctx, tabGetQuery, { key: () => [TAB_ID] as [string] }),
    shell: createQuery(ctx, getShellQuery, { key: () => [] as [] })
  };
});

/** One panel, one tab — the smallest structure a push can be seen to change. */
const ONE_TAB = {
  panels: { p1: { id: 'p1', tabIds: [TAB_ID], activeTabId: TAB_ID } },
  layout: { type: 'panel', panelId: 'p1' },
  activePanelId: 'p1',
  tabMeta: { [TAB_ID]: { id: TAB_ID, type: 'query', title: 'orders' } },
  detachedWindows: {}
} as unknown as WorkspaceShell;

let fakes: FakeDeps;
let trpc: FakeTrpc;
let root: ReturnType<typeof mount> | null = null;
let answerShell!: (shell: WorkspaceShell) => void;

function mount() {
  return createRoot(harness, {
    deps: { ...fakes.deps, events: createAppEvents(), trpc: trpc.client } as never,
    queries: queryEngine({ defaults: QUERY_DEFAULTS })
  });
}

beforeEach(() => {
  fakes = createFakeDeps();
  trpc = createFakeTrpc();
});

afterEach(() => {
  root?.dispose();
  root = null;
});

it('keeps the result when a tab.get issued before the run answers after it', async () => {
  let answer!: (tab: Tab) => void;
  trpc.answers.set(
    'tab.get',
    new Promise<Tab>((resolve) => {
      answer = resolve;
    })
  );

  root = mount();
  // The subscriber's own fetch goes out and hangs — the sidecar has not answered it yet.
  void root.api.tab.data;
  await Promise.resolve();

  // The query finishes server-side and the sidecar pushes its post-write read-back.
  trpc.push('tab:execute-complete', { tabId: TAB_ID, tab: EXECUTED });
  expect((tabGetQuery.peek(TAB_ID) as QueryTab).result?.value).toHaveLength(2);

  // Only now does the earlier request answer, with the body the tab had before the run.
  answer(RESULTLESS);
  await new Promise((r) => setTimeout(r, 10));

  const body = tabGetQuery.peek(TAB_ID) as QueryTab;
  expect(body.result?.value, 'the stale tab.get overwrote the executed body').toHaveLength(2);
});

it('does the same for the executing flag an execute-start installs', async () => {
  let answer!: (tab: Tab) => void;
  trpc.answers.set(
    'tab.get',
    new Promise<Tab>((resolve) => {
      answer = resolve;
    })
  );

  root = mount();
  void root.api.tab.data;
  await Promise.resolve();

  const started = {
    ...RESULTLESS,
    result: { executing: true, startedAt: '2026-08-19T00:00:00Z' }
  } as unknown as QueryTab;
  trpc.push('tab:execute-start', { tabId: TAB_ID, operationId: 'op-1', tab: started });

  answer(RESULTLESS);
  await new Promise((r) => setTimeout(r, 10));

  // A lost execute-start leaves the toolbar's Run button live during a running query.
  expect((tabGetQuery.peek(TAB_ID) as QueryTab).result?.executing).toBe(true);
});

it('keeps a pushed structure change when a getShell issued before it answers after', async () => {
  trpc.answers.set('workspace.getShell', ONE_TAB);
  root = mount();
  void root.api.shell.data;
  await new Promise((r) => setTimeout(r, 10));
  expect(getShellQuery.peek()?.panels['p1']?.tabIds).toEqual([TAB_ID]);

  // The stream connects (or reconnects) and `onStarted` refetches the shell. It hangs.
  let answer!: (shell: WorkspaceShell) => void;
  trpc.answers.set(
    'workspace.getShell',
    new Promise<WorkspaceShell>((resolve) => {
      answer = resolve;
    })
  );
  trpc.subscription.onStarted?.();
  await Promise.resolve();

  // A second tab is opened while that read is still outstanding.
  trpc.push('workspace:tab-added', {
    tab: { id: 'tab-2', type: 'query', title: 'customers' },
    panelId: 'p1'
  });
  expect(getShellQuery.peek()?.panels['p1']?.tabIds).toEqual([TAB_ID, 'tab-2']);

  // The read answers with the workspace as it was before that tab existed.
  answer(ONE_TAB);
  await new Promise((r) => setTimeout(r, 10));

  expect(
    getShellQuery.peek()?.panels['p1']?.tabIds,
    'the stale getShell undid the tab the push added'
  ).toEqual([TAB_ID, 'tab-2']);
});

it('leaves the FIRST shell load alone — writeShell must not cancel it', async () => {
  // `writeShell`'s own contract, not a handler's: with NOTHING cached, the in-flight read IS the
  // workspace arriving, so superseding it strands the app. `Entry.setData` also flips an
  // idle/pending entry to `success` whatever it is handed, so the write would pin `status:
  // 'success'` over no data for the whole `staleTime`. Driven directly because the five server-push
  // callers each peek and fall back to `invalidateAll()`; the two optimistic ones
  // (`activateTabOptimistically`, the favourite rename) do not, and this is what makes them safe.
  trpc.answers.set(
    'workspace.getShell',
    new Promise<WorkspaceShell>((resolve) => {
      answerShell = resolve;
    })
  );
  root = mount();
  void root.api.shell.data;
  await Promise.resolve();

  writeShell(getShellQuery, (shell) => ({ ...shell, activePanelId: 'p9' }));

  answerShell(ONE_TAB);
  await new Promise((r) => setTimeout(r, 10));

  expect(getShellQuery.peek(), 'the first load was cancelled and never replaced').toBeDefined();
  expect(root.api.shell.status.peek()).toBe('success');
});

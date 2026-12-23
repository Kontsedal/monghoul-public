/**
 * The push half, end to end.
 *
 * `root.client.integration.test.ts` proves the tree can ASK the sidecar something. This file proves the other
 * direction: the sidecar's SSE stream reaches the tree and updates it with no test-side
 * invalidation at all. The listener lives in `data/serverPush/serverPush.controller.ts`, outside React, so
 * a headless root can observe the consequence of a write: `executeTab` returns `void` and the
 * result arrives only on `tab:execute-complete`.
 *
 * Every assertion here is therefore about a value that NOTHING in the test wrote: a
 * mutation goes out over HTTP, the sidecar broadcasts, and the tree's own signals move.
 */

import {
  createIntegrationHarness,
  type IntegrationHarness,
  startSharedSidecar,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { MONGO_URI } from '@tests/clientIntegration/mongo';
import { addConnection } from '@tests/clientIntegration/profileRoutes';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

let harness: IntegrationHarness;

beforeAll(async () => {
  await startSharedSidecar();
}, 90_000);

afterAll(async () => {
  await stopSharedSidecar();
});

afterEach(async () => {
  await harness?.dispose();
});

describe('the sidecar’s SSE stream reaches the tree', () => {
  it('lands a tab created over HTTP in the workspace structure', async () => {
    harness = await createIntegrationHarness({ isolate: true });
    const app = harness.root;
    await waitFor(() => app.api.isShellLoading.peek() === false, { label: 'shell load' });
    const panelId = Object.keys(app.api.shell.peek()?.panels ?? {})[0];
    expect(panelId).toBeDefined();
    expect(app.api.shell.peek()?.tabMeta).toEqual({});

    // No `refetch`, no `invalidate` from the test: `tab.addMarkdown` makes the sidecar
    // broadcast `workspace:tab-added`, and `serverPushController`'s handler patches the
    // structure. If the subscription were not up, `tabMeta` would stay empty forever.
    const created = await harness.trpc.tab.addMarkdown.mutate({
      title: 'push-probe',
      content: '# hello'
    });

    await waitFor(() => Object.keys(app.api.shell.peek()?.tabMeta ?? {}).length === 1, {
      label: 'tab-added push'
    });
    const meta = app.api.shell.peek()?.tabMeta[created.id];
    expect(meta?.title).toBe('push-probe');
    expect(app.api.shell.peek()?.panels[panelId!]?.tabIds).toContain(created.id);
  });

  it('removes a tab on the granular close push, and clears its editor buffers', async () => {
    harness = await createIntegrationHarness({ isolate: true });
    const app = harness.root;
    await waitFor(() => app.api.isShellLoading.peek() === false, { label: 'shell load' });

    // TWO tabs on purpose: `WorkspaceModel.removeTab` only broadcasts the granular
    // `workspace:tab-removed` when the panel still has tabs left (see the next case).
    const keep = await harness.trpc.tab.addMarkdown.mutate({ title: 'keep', content: '#' });
    const doomed = await harness.trpc.tab.addMarkdown.mutate({ title: 'doomed', content: '#' });
    await waitFor(() => Object.keys(app.api.shell.peek()?.tabMeta ?? {}).length === 2, {
      label: 'both tab-added pushes'
    });

    await harness.trpc.tab.remove.mutate({ id: doomed.id });

    await waitFor(() => Object.keys(app.api.shell.peek()?.tabMeta ?? {}).length === 1, {
      label: 'tab-removed push'
    });
    expect(Object.keys(app.api.shell.peek()?.tabMeta ?? {})).toEqual([keep.id]);
    // The handler's other half, through the deps seam — the branch that had no test at
    // all while the listener was a hook.
    expect(harness.fakes.editorBuffer.cleared).toEqual([doomed.id]);
  });

  it('clears them for the last tab in a panel too, which takes the coarse branch', async () => {
    // `WorkspaceModel.removeTab` broadcasts `workspace:invalidate` rather than
    // `workspace:tab-removed` when the panel empties, because the layout changed with it. That
    // event names the closed tab (nothing else that emits it does), so the editor code and the
    // builder or code mode of the closed tab leave the in-memory stores at once.
    harness = await createIntegrationHarness({ isolate: true });
    const app = harness.root;
    await waitFor(() => app.api.isShellLoading.peek() === false, { label: 'shell load' });

    const only = await harness.trpc.tab.addMarkdown.mutate({ title: 'only', content: '#' });
    await waitFor(() => Object.keys(app.api.shell.peek()?.tabMeta ?? {}).length === 1, {
      label: 'tab-added push'
    });

    await harness.trpc.tab.remove.mutate({ id: only.id });

    // The structure reconciles through the coarse invalidate + refetch rather than a patch,
    // which is why the id has to ride along explicitly.
    await waitFor(() => Object.keys(app.api.shell.peek()?.tabMeta ?? {}).length === 0, {
      label: 'workspace:invalidate refetch'
    });
    expect(harness.fakes.editorBuffer.cleared).toEqual([only.id]);
  });

  it('flips a connection to online off the status push — real pool, real Mongo', async () => {
    // The first Mongo-backed case in the suite: `connectionTree.connect` opens a real
    // pool against the `mongodb-plain` container (docker/docker-compose.test.yml, 27025) and
    // broadcasts `connectionStatus:changed`. The status the sidebar renders is an olas
    // query whose ONLY invalidator is that push — so this asserts the whole chain,
    // sidecar to signal, with nothing refetched by hand.
    harness = await createIntegrationHarness({ isolate: true });
    const conn = await addConnection(harness.trpc, {
      name: 'push-status-probe',
      uri: MONGO_URI
    });

    // `connectionStatuses` is the sidebar's subscription, so the sidebar has to exist
    // for the entry to be bound — an invalidation with no subscriber is a no-op.
    const sidebar = harness.root.api.ensureSidebar();
    await waitFor(() => sidebar.connectionStatuses.peek() !== undefined, {
      label: 'statuses load'
    });
    expect(sidebar.connectionStatuses.peek()?.[conn.id]).not.toBe('online');

    await harness.trpc.connectionTree.connect.mutate({ connectionId: conn.id });

    await waitFor(() => sidebar.connectionStatuses.peek()?.[conn.id] === 'online', {
      label: 'connectionStatus:changed push'
    });
  });
});

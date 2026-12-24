/**
 * The harness's own gate.
 *
 * These cases assert the SEAMS, not a feature: that a real `createAppRoot()` tree
 * talks to a real sidecar over HTTP, that the sidecar's SQLite state is what the
 * tree reads back, and that the faked capabilities are the ones injected. Every
 * branch-complete test that follows stands on exactly these four facts, so they
 * get their own file — if this one is red, nothing downstream means anything.
 *
 * No Docker needed here: the workspace shell, the UI state and the connection
 * list are sidecar-owned (SQLite), not MongoDB-owned. The Mongo-backed branches
 * (databases, collections, query execution) arrive with the golden path.
 */
import { defineController } from '@kontsedal/olas-core';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  startSharedSidecar,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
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

describe('the integration root reaches the real sidecar', () => {
  it('loads the workspace shell the sidecar created at first boot', async () => {
    harness = await createIntegrationHarness();
    const app = harness.root;

    // Eager at construction: `appController` subscribes to `getShellQuery`, so the
    // fetch is already in flight before the first assertion runs.
    await waitFor(() => app.api.isShellLoading.peek() === false, { label: 'shell load' });

    const shell = app.api.shell.peek();
    expect(shell).toBeDefined();
    // A fresh data dir gets one window and the `default-panel` row, created by
    // `AppDatabase`'s first-boot initialisation — so an empty `panels` map here
    // would mean the tree read someone else's (or no) database.
    expect(Object.keys(shell?.panels ?? {})).not.toHaveLength(0);
    expect(shell?.windows.length).toBeGreaterThan(0);
    expect(shell?.tabMeta).toEqual({});
  });

  it('reads back a connection the sidecar stored', async () => {
    harness = await createIntegrationHarness({ isolate: true });
    const app = harness.root;
    await waitFor(() => app.api.isConnectionsLoading.peek() === false, {
      label: 'connections load'
    });
    expect(app.api.connections.peek()).toEqual([]);

    // Through the same client the tree holds: real HTTP → real router → real SQLite.
    await addConnection(harness.trpc, {
      name: 'harness-probe',
      uri: 'mongodb://127.0.0.1:27025'
    });
    await app.api.refetchConnections();

    await waitFor(() => (app.api.connections.peek()?.length ?? 0) === 1, {
      label: 'connection row'
    });
    expect(app.api.connections.peek()?.[0]?.name).toBe('harness-probe');
  });

  it('loads the persisted UI state', async () => {
    harness = await createIntegrationHarness();
    const app = harness.root;
    await waitFor(() => app.api.isUiStateLoading.peek() === false, { label: 'uiState load' });
    expect(app.api.uiState.peek()).toBeDefined();
  });

  it('hands the fake capabilities down to a child controller', async () => {
    harness = await createIntegrationHarness();

    // A root exposes its api, not its deps, so the proof has to come from a
    // controller: this probe reads the same `ctx.deps` every real controller
    // gets. `attachFeature` is the session primitive kept for exactly this
    // (marked TEST-ONLY).
    const probe = defineController((ctx) => ({
      copy: (text: string) => ctx.deps.clipboard.writeText(text),
      save: () => ctx.deps.dialog.saveFileGrant('json', 'export.json'),
      remember: (value: string) => ctx.deps.kv.set('probe', value),
      recall: () => ctx.deps.kv.get('probe')
    }));
    const { api, dispose } = harness.root.api.attachFeature(probe, undefined);

    await api.copy('probe-text');
    expect(harness.fakes.clipboard.written).toEqual(['probe-text']);

    harness.fakes.dialog.nextSaveFile = null; // the user-cancelled branch
    expect(await api.save()).toBeNull();
    expect(harness.fakes.dialog.savedFile).toEqual([
      { fileType: 'json', defaultName: 'export.json' }
    ]);

    api.remember('value');
    expect(api.recall()).toBe('value');
    expect(harness.fakes.kv.get('probe')).toBe('value');

    dispose();
  });
});

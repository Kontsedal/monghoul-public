/**
 * A **bridge** test for `atlasApiKeysModal`: the unwrap layer between the controller's signals and
 * the plain-value controller the view renders.
 *
 * The part with teeth is the `useQuery(api.config)` subscription. The stored config arrives
 * asynchronously and three view-facing keys are projected off it (`configured`,
 * `existingProjectId`, `existingClusterName`), which decides whether the modal shows the "connect"
 * form or the "already connected / disconnect" state. The fixture in "reflects a connection that
 * is already configured" deliberately carries **no** `projectId`, so the controller's one-shot
 * prefill does not fire and `config.data` is the only thing that moves: that isolates the
 * subscription instead of letting the field write mask it.
 *
 * What the cases guard:
 *
 * 1. `useQuery(api.config)`. Reading `api.config.data.value` once instead lands the keys but the
 *    modal keeps offering to connect, with no disconnect button.
 * 2. `config.data` in the dependency list. Without it the memo holds the pre-load object, and the
 *    same case fails.
 * 3. `setPublicKey` must not be wired to `api.privateKey.set`, or typing the public key overwrites
 *    the private one ("round-trips both key fields").
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useAtlasApiKeysBridge } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.bridge';
import { atlasApiKeysController } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.controller';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

type ConfigState = { configured: boolean; projectId?: string; clusterName?: string };

function makeDeps(opts?: {
  config?: ConfigState;
  discover?: (input: unknown) => Promise<unknown>;
  save?: (input: unknown) => Promise<unknown>;
  remove?: (input: unknown) => Promise<unknown>;
}) {
  const calls: Array<{ procedure: string; input: unknown }> = [];
  const record = (procedure: string, impl?: (input: unknown) => Promise<unknown>) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input });
      return impl ? await impl(input) : { configured: true };
    }
  });

  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  // Removing the keys asks first.
  const confirm = { ask: vi.fn(async () => true) };

  const deps = {
    trpc: {
      atlas: {
        getConfigState: { query: async () => opts?.config ?? { configured: false } },
        discoverProject: record('discoverProject', opts?.discover),
        saveCredentials: record('saveCredentials', opts?.save),
        deleteCredentials: record('deleteCredentials', opts?.remove)
      },
      users: { getCapability: { query: async () => ({ kind: 'atlas-managed' }) } }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    confirm,
    diagnostics: {} as never,
    clipboard: {} as never,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls, toast, modals };
}

/**
 * Mounts the bridge and DRAINS the controller's in-flight queries inside `act`:
 * `createTestController` starts the controller's reads at construction, and `renderHook` returns
 * the moment React commits, so on a case that does not itself await, those promises resolve after
 * the test body has returned and re-render the mounted hook outside `act`. `createTestController`
 * returns a `Root<Api>`, so `waitForIdle()` is the same drain the app root offers.
 */
const mountBridge = async (opts?: Parameters<typeof makeDeps>[0]) => {
  const { deps, calls, toast, modals } = makeDeps(opts);
  const ctrl = createTestController(atlasApiKeysController, {
    deps: deps as never,
    props: { connectionId: 'c1', connectionName: 'Atlas prod', modalId: 'm1' }
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useAtlasApiKeysBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ctrl, calls, toast, modals };
};

/** Both keys filled: the precondition for every action but the prefill. */
async function withKeys(result: {
  current: { setPublicKey: (v: string) => void; setPrivateKey: (v: string) => void };
}) {
  await act(async () => {
    result.current.setPublicKey('pub-key');
    result.current.setPrivateKey('priv-key');
  });
}

/**
 * Every controller this file builds, disposed after each case. An undisposed controller from case
 * N keeps its subscriptions and REFETCHES on any invalidate case N+1 triggers, which prints a
 * cache dump or an assertion carrying the previous case's fixture under the name of the current
 * one.
 */
const built: Array<{ dispose: () => void }> = [];

afterEach(() => {
  // Inside `act` because this runs while the hook is still mounted — a file-local
  // `afterEach` runs BEFORE the global RTL cleanup that unmounts it — and disposing
  // tears down subscriptions, which re-renders the mounted hook.
  act(() => {
    for (const controller of built.splice(0)) controller.dispose();
  });
});

describe('useAtlasApiKeysBridge', () => {
  it('passes the modal identity through untouched', async () => {
    const { result } = await mountBridge();

    expect(result.current.connectionName).toBe('Atlas prod');
    expect(result.current.modalId).toBe('m1');
  });

  it('starts on the connect form with both key fields empty', async () => {
    const { result } = await mountBridge();

    expect(result.current.configured).toBe(false);
    expect(result.current.publicKey).toBe('');
    expect(result.current.privateKey).toBe('');
    expect(result.current.canSubmit).toBe(false);
    expect(result.current.revealPrivate).toBe(false);
    expect(result.current.detected).toBeNull();
  });

  it('reflects a connection that is already configured', async () => {
    // No `projectId` in the fixture, so the controller's one-shot prefill stays quiet
    // and the `config` subscription is the only thing that can re-render the hook.
    const { result } = await mountBridge({
      config: { configured: true, clusterName: 'prod-shard-0' }
    });

    await waitFor(() => expect(result.current.configured).toBe(true));
    expect(result.current.existingClusterName).toBe('prod-shard-0');
    expect(result.current.existingProjectId).toBeUndefined();
  });

  it('prefills the project id from stored config, once', async () => {
    const { result } = await mountBridge({
      config: { configured: true, projectId: 'proj-123', clusterName: 'prod-shard-0' }
    });

    await waitFor(() => expect(result.current.projectId).toBe('proj-123'));
    expect(result.current.existingProjectId).toBe('proj-123');
  });

  it('round-trips both key fields', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.setPublicKey('pub-key'));
    await act(async () => result.current.setPrivateKey('priv-key'));

    expect(result.current.publicKey).toBe('pub-key');
    expect(result.current.privateKey).toBe('priv-key');
  });

  it('enables submit only once both keys are present', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.setPublicKey('pub-key'));
    expect(result.current.canSubmit).toBe(false);

    await act(async () => result.current.setPrivateKey('priv-key'));
    expect(result.current.canSubmit).toBe(true);
  });

  it('toggles the private-key reveal', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.setRevealPrivate(true));

    expect(result.current.revealPrivate).toBe(true);
  });

  it('round-trips the project id field', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.setProjectId('proj-typed'));

    expect(result.current.projectId).toBe('proj-typed');
  });

  describe('the actions', () => {
    it('auto-detects a project and surfaces it', async () => {
      const { result, calls } = await mountBridge({
        discover: async () => ({
          found: true,
          projectId: 'proj-found',
          clusterName: 'c0',
          projectName: 'My Project'
        })
      });
      await withKeys(result);

      await act(async () => {
        await result.current.autoDetect();
      });

      expect(calls.some((c) => c.procedure === 'discoverProject')).toBe(true);
      await waitFor(() =>
        expect(result.current.detected).toMatchObject({
          projectId: 'proj-found',
          projectName: 'My Project'
        })
      );
      expect(result.current.projectId).toBe('proj-found');
    });

    it('refuses to auto-detect before both keys are entered', async () => {
      const { result, calls, toast } = await mountBridge();

      await act(async () => {
        await result.current.autoDetect();
      });

      expect(calls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith('Enter both API keys first');
    });

    it('saves the credentials and closes', async () => {
      const { result, calls, modals } = await mountBridge({
        save: async () => ({ configured: true, clusterName: 'prod-shard-0' })
      });
      await withKeys(result);

      await act(async () => {
        await result.current.submit();
      });

      expect(calls.some((c) => c.procedure === 'saveCredentials')).toBe(true);
      expect(modals.close).toHaveBeenCalledWith('m1');
    });

    it('trims the keys before sending them', async () => {
      const { result, calls } = await mountBridge();
      await act(async () => {
        result.current.setPublicKey('  pub-key  ');
        result.current.setPrivateKey('  priv-key  ');
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(calls.find((c) => c.procedure === 'saveCredentials')?.input).toMatchObject({
        publicKey: 'pub-key',
        privateKey: 'priv-key'
      });
    });

    it('disconnects and closes', async () => {
      const { result, calls, modals } = await mountBridge({ config: { configured: true } });

      await act(async () => {
        await result.current.disconnect();
      });

      expect(calls.some((c) => c.procedure === 'deleteCredentials')).toBe(true);
      expect(modals.close).toHaveBeenCalledWith('m1');
    });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    const first = result.current;

    await act(async () => result.current.setPublicKey('pub-key'));

    expect(result.current).not.toBe(first);
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await waitFor(() => expect(result.current.configured).toBe(false));
    const first = result.current;

    rerender();
    // The setters come off `api`, not off the `useField` results — that is what lets
    // the memo hold here rather than rebuilding on every render.
    expect(result.current).toBe(first);
  });
});

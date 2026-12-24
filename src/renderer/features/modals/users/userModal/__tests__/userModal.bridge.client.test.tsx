/**
 * A bridge test for `userModal`: the layer between the controller's signals and the plain-value
 * controller the view renders.
 *
 * Every case below destructures the setter off the returned object before calling it, the way a
 * view does: a raw olas setter is `this`-dependent and throws once detached.
 *
 * The setters are wrapped and routed through `api`, not handed out as `useField().set`.
 * `useField` builds a fresh setter on every render, so naming those in the memo's dependency
 * array would hand back a new object every time and defeat the memo, re-rendering every `memo()`
 * child below it. "keeps the same object across a render that changed nothing" guards that.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useUserModalBridge } from '@renderer/features/modals/users/userModal/userModal.bridge';
import { userModalController } from '@renderer/features/modals/users/userModal/userModal.controller';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ROLES = [
  { role: 'read', db: 'shop' },
  { role: 'readWrite', db: 'logs' },
  { role: 'dbAdmin', db: 'admin' }
];

function makeDeps(over: { capability?: unknown; roles?: unknown[] } = {}) {
  const calls: Array<{ procedure: string; input: unknown }> = [];
  const record = (procedure: string) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input });
      return { success: true };
    }
  });

  const deps = {
    trpc: {
      users: {
        getCapability: { query: async () => over.capability ?? { mode: 'self-managed' } },
        listRoles: { query: async () => over.roles ?? ROLES },
        createUser: record('createUser'),
        changePassword: record('changePassword'),
        setUserRoles: record('setUserRoles'),
        updateUserProfile: record('updateUserProfile')
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls };
}

/**
 * Mounts the bridge and drains the controller's in-flight queries inside `act`.
 *
 * `createTestController` starts the controller's reads at construction and `renderHook` returns
 * as soon as React commits, so on a case that does not await, those promises resolve after the
 * test body returns and re-render the hook outside `act`. `waitForIdle()` is the drain.
 */
const mountBridge = async (
  props: Record<string, unknown> = {},
  over: { capability?: unknown; roles?: unknown[] } = {}
) => {
  const { deps, calls } = makeDeps(over);
  const ctrl = createTestController(userModalController, {
    deps: deps as never,
    props: { connectionId: 'c1', mode: 'create', modalId: 'm1', ...props } as never
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useUserModalBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ctrl, calls };
};

/**
 * Every controller this file builds, disposed after each case. `createTestController` starts the
 * controller's reads at construction, so an undisposed one keeps its subscriptions and refetches
 * on any invalidate a later case triggers, which leaks its fixture into that case's failures.
 */
const built: Array<{ dispose: () => void }> = [];

afterEach(() => {
  // Inside `act`: this runs while the hook is still mounted (a file-local `afterEach` runs before
  // the global RTL cleanup), and disposing tears down subscriptions, which re-renders it.
  act(() => {
    for (const controller of built.splice(0)) controller.dispose();
  });
});

describe('useUserModalBridge', () => {
  it('passes the mode and modal identity straight through', async () => {
    const { result } = await mountBridge();

    expect(result.current.mode).toBe('create');
    expect(result.current.modalId).toBe('m1');
  });

  it('starts a new user empty, on the admin auth database', async () => {
    const { result } = await mountBridge();

    expect(result.current.username).toBe('');
    expect(result.current.authDb).toBe('admin');
    expect(result.current.canSubmit).toBe(false);
    expect(result.current.isPending).toBe(false);
  });

  it('carries every form field, called after destructuring', async () => {
    const { result } = await mountBridge();
    const { setUsername, setAuthDb, setPassword, setDescription } = result.current;

    await act(async () => {
      setUsername('reporting');
      setAuthDb('shop');
      setPassword('hunter2');
      setDescription('read-only reporting account');
    });

    await waitFor(() => expect(result.current.username).toBe('reporting'));
    expect(result.current.authDb).toBe('shop');
    expect(result.current.password).toBe('hunter2');
    expect(result.current.description).toBe('read-only reporting account');
  });

  it('reveals the password through a wrapped signal setter', async () => {
    const { result } = await mountBridge();
    expect(result.current.revealPassword).toBe(false);

    const { setRevealPassword } = result.current;
    await act(async () => setRevealPassword(true));
    await waitFor(() => expect(result.current.revealPassword).toBe(true));
  });

  it('generates a password into the field', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.generatePassword());
    await waitFor(() => expect(result.current.password.length).toBeGreaterThan(0));
  });

  it('flags a password holding characters a connection URI would eat', async () => {
    const { result } = await mountBridge();
    expect(result.current.hasSpecialChars).toBe(false);

    // `: / ? # [ ] @` are the URI-significant ones, so they need escaping downstream.
    await act(async () => result.current.setPassword('p@ss/word'));
    await waitFor(() => expect(result.current.hasSpecialChars).toBe(true));

    await act(async () => result.current.setPassword('plainpassword'));
    await waitFor(() => expect(result.current.hasSpecialChars).toBe(false));
  });

  it('offers the roles the server knows about once they load', async () => {
    const { result } = await mountBridge();

    await waitFor(() => expect(result.current.availableRoles).toHaveLength(3));
    expect(result.current.rolesLoading).toBe(false);
    expect(result.current.rolesError).toBe(false);
  });

  it('hands the view an empty list rather than undefined while the roles load', async () => {
    const { result } = await mountBridge();

    // Before the query settles the controller's value is undefined; the view contract is
    // an array it can map over.
    expect(Array.isArray(result.current.availableRoles)).toBe(true);
  });

  it('reports a failed role lookup so the view can say so', async () => {
    const { deps } = makeDeps();
    (
      deps as never as { trpc: { users: { listRoles: { query: () => Promise<never> } } } }
    ).trpc.users.listRoles.query = () => Promise.reject(new Error('not authorised'));
    const ctrl = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' } as never
    });
    built.push(ctrl as unknown as { dispose: () => void });
    const { result } = renderHook(() => useUserModalBridge(ctrl.api));

    await waitFor(() => expect(result.current.rolesError).toBe(true));
    expect(result.current.availableRoles).toEqual([]);
  });

  it('edits the role list through a wrapped setter', async () => {
    const { result } = await mountBridge();
    expect(result.current.roles).toEqual([]);

    const { setRoles } = result.current;
    await act(async () => setRoles([{ role: 'read', db: 'shop' }]));

    await waitFor(() => expect(result.current.roles).toEqual([{ role: 'read', db: 'shop' }]));
  });

  it('describes what the role edit will change', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.setRoles([{ role: 'read', db: 'shop' }]));
    await waitFor(() => expect(result.current.roleDiff).toBeTruthy());
  });

  it('marks an Atlas deployment, which offers different fields', async () => {
    const { result } = await mountBridge({}, { capability: { mode: 'atlas-managed' } });

    await waitFor(() => expect(result.current.isAtlas).toBe(true));
  });

  it('submits once the form is complete', async () => {
    const { result, calls } = await mountBridge();

    await act(async () => {
      result.current.setUsername('reporting');
      result.current.setPassword('hunter2');
    });
    await waitFor(() => expect(result.current.canSubmit).toBe(true));

    await act(async () => {
      await result.current.submit();
    });
    await waitFor(() => expect(calls.some((c) => c.procedure === 'createUser')).toBe(true));
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    const first = result.current;

    await act(async () => result.current.setUsername('reporting'));
    await waitFor(() => expect(result.current).not.toBe(first));
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await waitFor(() => expect(result.current.availableRoles).toHaveLength(3));
    const first = result.current;

    rerender();
    // The setters are routed through `api`, which never moves. Naming the five `useField().set`
    // functions in the dependency array would hand back a new object on every render.
    expect(result.current).toBe(first);
  });
});

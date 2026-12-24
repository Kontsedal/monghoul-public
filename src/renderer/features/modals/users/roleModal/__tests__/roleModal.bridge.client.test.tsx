/**
 * A bridge test for `roleModal`: the layer between the controller's signals and the plain-value
 * controller the view renders.
 *
 * Two things here have teeth: the `use(api.privRows)` subscription behind the whole
 * privilege-row editor, and `useQuery(api.availableRoles)`, which feeds the inherited-roles
 * picker its options on its own schedule.
 *
 * "Seeds the privilege rows from the server in edit mode" does not pin the `privRows`
 * subscription: `inheritedRoles` is seeded in the same tick and is subscribed, so the re-render
 * it triggers refreshes the stale `privRows` read before the assertion runs. The seed test pins
 * the behaviour; the editor tests pin the subscription.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { rolesQuery, usersListQuery } from '@renderer/data/queries/connections/users';
import { useRoleModalBridge } from '@renderer/features/modals/users/roleModal/roleModal.bridge';
import { roleModalController } from '@renderer/features/modals/users/roleModal/roleModal.controller';
import type { RoleModalProps } from '@renderer/features/modals/users/roleModal/roleModal.types';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

type RoleFixture = {
  privileges?: Array<{ resource: { db: string; collection: string }; actions: string[] }>;
  roles?: Array<{ role: string; db: string }>;
};

function makeDeps(opts?: { role?: RoleFixture; listRoles?: () => Promise<unknown> }) {
  const calls: Array<{ procedure: string; input: unknown }> = [];
  const record = (procedure: string) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input });
      return undefined;
    }
  });

  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };

  const deps = {
    trpc: {
      users: {
        getRole: { query: async () => opts?.role ?? { privileges: [], roles: [] } },
        listRoles: { query: opts?.listRoles ?? (async () => []) },
        createRole: record('createRole'),
        setRolePrivileges: record('setRolePrivileges'),
        setRoleInheritedRoles: record('setRoleInheritedRoles')
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls, toast, modals };
}

const baseProps: RoleModalProps = { connectionId: 'c1', mode: 'create', modalId: 'm1' };

/**
 * Mounts the bridge and drains the controller's in-flight queries inside `act`.
 *
 * `createTestController` starts the controller's reads at construction and `renderHook` returns
 * as soon as React commits, so on a case that does not await, those promises resolve after the
 * test body returns and re-render the hook outside `act`. `waitForIdle()` is the drain.
 */
const mountBridge = async (
  props: Partial<RoleModalProps> = {},
  opts?: Parameters<typeof makeDeps>[0]
) => {
  const { deps, calls, toast, modals } = makeDeps(opts);
  const ctrl = createTestController(roleModalController, {
    deps: deps as never,
    props: { ...baseProps, ...props }
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useRoleModalBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ctrl, calls, toast, modals };
};

const editProps: Partial<RoleModalProps> = {
  mode: 'edit',
  role: { role: 'reporter', db: 'admin' },
  connectionName: 'Local'
};

/** The invalidations the submit path fires; stubbed so the tests do not hit a real cache. */
let invalidateRoles: MockInstance;
let invalidateUsersList: MockInstance;

beforeEach(() => {
  invalidateRoles = vi.spyOn(rolesQuery, 'invalidateAll').mockResolvedValue(undefined);
  invalidateUsersList = vi.spyOn(usersListQuery, 'invalidateAll').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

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

describe('useRoleModalBridge', () => {
  it('passes the modal identity and mode through untouched', async () => {
    const { result } = await mountBridge({ connectionName: 'Local' });

    expect(result.current.mode).toBe('create');
    expect(result.current.connectionName).toBe('Local');
    expect(result.current.modalId).toBe('m1');
  });

  it('create mode starts empty on admin, with submit disabled', async () => {
    const { result } = await mountBridge();

    expect(result.current.roleName).toBe('');
    expect(result.current.db).toBe('admin');
    expect(result.current.privRows).toEqual([]);
    expect(result.current.inheritedRoles).toEqual([]);
    expect(result.current.canSubmit).toBe(false);
  });

  it('round-trips the name and db fields', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.setRoleName('reporter'));
    await act(async () => result.current.setDb('reporting'));

    expect(result.current.roleName).toBe('reporter');
    expect(result.current.db).toBe('reporting');
    expect(result.current.canSubmit).toBe(true);
  });

  it('seeds the privilege rows from the server in edit mode', async () => {
    const { result } = await mountBridge(editProps, {
      role: {
        privileges: [{ resource: { db: 'app', collection: 'orders' }, actions: ['find'] }],
        roles: [{ role: 'read', db: 'app' }]
      }
    });

    await waitFor(() => expect(result.current.privRows).toHaveLength(1));
    expect(result.current.privRows[0]).toMatchObject({
      resource: { db: 'app', collection: 'orders' },
      actions: ['find']
    });
    expect(result.current.inheritedRoles).toEqual([{ role: 'read', db: 'app' }]);
  });

  it('offers the server’s roles to the inherit picker', async () => {
    const { result } = await mountBridge(
      {},
      {
        listRoles: async () => [
          { role: 'read', db: 'app', isBuiltin: true },
          { role: 'reporter', db: 'admin', isBuiltin: false }
        ]
      }
    );

    await waitFor(() => expect(result.current.availableRoles).toHaveLength(2));
    expect(result.current.availableRoles[0]).toMatchObject({ role: 'read' });
  });

  it('defaults the picker options to an empty list before they load', async () => {
    const { result } = await mountBridge();

    expect(result.current.availableRoles).toEqual([]);
  });

  describe('the privilege-row editor', () => {
    it('adds a row seeded with the current db', async () => {
      const { result } = await mountBridge();
      await act(async () => result.current.setDb('reporting'));

      await act(async () => result.current.addRow());

      expect(result.current.privRows).toHaveLength(1);
      expect(result.current.privRows[0]?.resource).toEqual({ db: 'reporting', collection: '' });
    });

    it('removes a row by id', async () => {
      const { result } = await mountBridge();
      await act(async () => result.current.addRow());
      const id = result.current.privRows[0]?.id as string;

      await act(async () => result.current.removeRow(id));

      expect(result.current.privRows).toEqual([]);
    });

    it('retargets a row’s resource', async () => {
      const { result } = await mountBridge();
      await act(async () => result.current.addRow());
      const id = result.current.privRows[0]?.id as string;

      await act(async () => result.current.setRowResource(id, { db: 'app', collection: 'orders' }));

      expect(result.current.privRows[0]?.resource).toEqual({ db: 'app', collection: 'orders' });
    });

    it('toggles a single action on and back off', async () => {
      const { result } = await mountBridge();
      await act(async () => result.current.addRow());
      const id = result.current.privRows[0]?.id as string;

      await act(async () => result.current.toggleRowAction(id, 'find'));
      expect(result.current.privRows[0]?.actions).toEqual(['find']);

      await act(async () => result.current.toggleRowAction(id, 'find'));
      expect(result.current.privRows[0]?.actions).toEqual([]);
    });

    it('toggles a whole action group at once, without duplicating overlaps', async () => {
      const { result } = await mountBridge();
      await act(async () => result.current.addRow());
      const id = result.current.privRows[0]?.id as string;
      await act(async () => result.current.toggleRowAction(id, 'find'));

      await act(async () => result.current.toggleRowGroup(id, ['find', 'insert'], true));
      expect(result.current.privRows[0]?.actions).toEqual(['find', 'insert']);

      await act(async () => result.current.toggleRowGroup(id, ['find', 'insert'], false));
      expect(result.current.privRows[0]?.actions).toEqual([]);
    });
  });

  describe('submit', () => {
    it('creates the role with its trimmed name, then closes', async () => {
      const { result, calls, modals } = await mountBridge();
      await act(async () => {
        result.current.setRoleName('  reporter  ');
        result.current.setDb('  admin  ');
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(calls.find((c) => c.procedure === 'createRole')?.input).toMatchObject({
        role: 'reporter',
        db: 'admin'
      });
      expect(invalidateRoles).toHaveBeenCalled();
      expect(invalidateUsersList).toHaveBeenCalled();
      expect(modals.close).toHaveBeenCalledWith('m1');
    });

    it('drops rows that grant no actions', async () => {
      const { result, calls } = await mountBridge();
      await act(async () => {
        result.current.setRoleName('reporter');
        result.current.addRow();
      });
      await act(async () => result.current.addRow());
      const kept = result.current.privRows[0]?.id as string;
      await act(async () => result.current.toggleRowAction(kept, 'find'));

      await act(async () => {
        await result.current.submit();
      });

      const input = calls.find((c) => c.procedure === 'createRole')?.input as {
        privileges: unknown[];
      };
      expect(input.privileges).toHaveLength(1);
    });

    it('edit mode writes privileges and inherited roles separately', async () => {
      const { result, calls, modals } = await mountBridge(editProps);
      await waitFor(() => expect(result.current.isPending).toBe(false));

      await act(async () => {
        await result.current.submit();
      });

      expect(calls.some((c) => c.procedure === 'setRolePrivileges')).toBe(true);
      expect(calls.some((c) => c.procedure === 'setRoleInheritedRoles')).toBe(true);
      expect(calls.some((c) => c.procedure === 'createRole')).toBe(false);
      expect(modals.close).toHaveBeenCalledWith('m1');
    });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    const first = result.current;

    await act(async () => result.current.setRoleName('reporter'));

    expect(result.current).not.toBe(first);
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await waitFor(() => expect(result.current.availableRoles).toEqual([]));
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);
  });
});

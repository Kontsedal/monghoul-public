/**
 * A bridge test for `mcpModal`: the layer between the controller's signals and the plain-value
 * controller the view renders.
 *
 * Two things beyond the usual unwrap live here and are what the cases target:
 *
 * - **The change event stops at the bridge.** `handlePortChange` takes a React `ChangeEvent` and
 *   hands the controller a bare string, so the controller never sees a DOM type.
 * - **Six handlers are `void`-wrapped** so the view gets `() => void` rather than a floating
 *   promise. They are wrapped in `useCallback` keyed on `api`, which is why the returned object
 *   stays stable across a render that changed nothing.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useMCPModalBridge } from '@renderer/features/modals/system/mcpModal/mcpModal.bridge';
import { mcpModalController } from '@renderer/features/modals/system/mcpModal/mcpModal.controller';
import type { MCPSettings } from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, describe, expect, it, vi } from 'vitest';

const SETTINGS = {
  enabled: true,
  reviewModeEnabled: false,
  url: 'http://localhost:9090/mcp',
  token: 'abc123',
  port: null,
  activePort: 9090,
  scope: { mode: 'all', connections: [] },
  // The real settings always carry a policy (the repository derives one when the column is NULL),
  // and the bridge surfaces its per-tool exceptions, so the fixture must have the real shape.
  toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
} as unknown as MCPSettings;

const CONNECTIONS = [
  { id: 'c1', name: 'Staging', databases: [{ name: 'shop' }, { name: 'admin' }] },
  { id: 'c2', name: 'Production', databases: [{ name: 'payroll' }] }
];

function makeDeps() {
  const calls: Array<{ procedure: string; input: unknown }> = [];
  const record = (procedure: string) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input });
      return { success: true };
    }
  });

  const deps = {
    trpc: {
      mcp: {
        getSettings: { query: vi.fn(async () => SETTINGS) },
        updateSettings: record('updateSettings'),
        regenerateToken: record('regenerateToken')
      },
      providerProfiles: fakeProfileRoutes(() => CONNECTIONS)
    },
    queryClient: {} as never,
    events: {} as never,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    diagnostics: {} as never,
    clipboard: { writeText: vi.fn(async () => {}) },
    opener: { openUrl },
    dialog: {} as never,
    formatter: {} as never,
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
/** The opener every mounted controller gets; the guide link goes through it. */
const openUrl = vi.fn(async (_url: string) => {});

const mountBridge = async () => {
  const { deps, calls } = makeDeps();
  const ctrl = createTestController(mcpModalController, {
    deps: deps as never,
    props: {} as never
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useMCPModalBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ctrl, calls };
};

const changeEvent = (value: string) =>
  ({ target: { value } }) as unknown as React.ChangeEvent<HTMLInputElement>;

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

describe('useMCPModalBridge', () => {
  it('surfaces the settings once the olas query resolves', async () => {
    const { result } = await mountBridge();

    await waitFor(() => expect(result.current.settings).toMatchObject({ enabled: true }));
    expect(result.current.isLoading).toBe(false);
  });

  it('builds the connection URL the user copies', async () => {
    const { result } = await mountBridge();

    await waitFor(() => expect(result.current.serverUrl).toContain('9090'));
    expect(result.current.snippets.length).toBeGreaterThan(0);
  });

  it('hands the controller the port value, not the React event', async () => {
    const { result, calls } = await mountBridge();
    await waitFor(() => expect(result.current.settings).toBeTruthy());

    // Typing alone writes nothing — the field is a draft, and a half-typed port is not a port.
    await act(async () => {
      result.current.handlePortChange(changeEvent('4000'));
    });
    expect(calls.some((c) => c.procedure === 'updateSettings')).toBe(false);
    expect(result.current.portValue).toBe('4000');

    await act(async () => {
      result.current.handlePortCommit();
    });

    await waitFor(() => expect(calls.some((c) => c.procedure === 'updateSettings')).toBe(true));
    const update = calls.find((c) => c.procedure === 'updateSettings')!;
    // A DOM event never reaches the controller — it takes the bare value.
    expect(update.input).toMatchObject({ port: 4000 });
  });

  it('repaints when a setting is written', async () => {
    const { result, calls } = await mountBridge();
    await waitFor(() => expect(result.current.settings).toBeTruthy());

    await act(async () => {
      result.current.handleSetPolicy('database', 'allow');
    });

    await waitFor(() => expect(calls.some((c) => c.procedure === 'updateSettings')).toBe(true));
  });

  it('opens the 2.0 tool guide through the controller', async () => {
    const { result } = await mountBridge();
    // Pulled off the object, as the view's onClick takes it.
    const { openMigrationGuide } = result.current;
    await act(async () => openMigrationGuide());
    expect(openUrl).toHaveBeenLastCalledWith(
      'https://monghoul.com/docs/reference/mcp-2-migration/'
    );
  });

  it('selects a snippet through the wrapped setter', async () => {
    const { result } = await mountBridge();
    await waitFor(() => expect(result.current.snippets.length).toBeGreaterThan(0));

    const target = result.current.snippets[1]?.id ?? result.current.snippets[0]!.id;
    // Pulled off the object: a raw olas setter would throw detached.
    const { setActiveSnippet } = result.current;
    await act(async () => setActiveSnippet(target));

    await waitFor(() => expect(result.current.activeSnippet).toBe(target));
  });

  it('restricts the scope and lists the connections to pick from', async () => {
    const { result } = await mountBridge();
    await waitFor(() => expect(result.current.settings).toBeTruthy());
    expect(result.current.scopeRestricted).toBe(false);

    await act(async () => result.current.handleToggleScopeRestricted());
    await waitFor(() => expect(result.current.scopeRows.length).toBeGreaterThan(0));
    expect(result.current.scopeRows.map((r) => r.name)).toEqual(['Staging', 'Production']);
  });

  it('expands a connection in the access picker', async () => {
    const { result } = await mountBridge();
    await waitFor(() => expect(result.current.settings).toBeTruthy());
    await act(async () => result.current.handleToggleScopeRestricted());
    await waitFor(() => expect(result.current.scopeRows.length).toBeGreaterThan(0));

    expect(result.current.scopeRows[0]?.expanded).toBe(false);
    await act(async () => result.current.toggleScopeConnectionExpanded('c1'));

    // The rows are rebuilt, so a stale memo would hide the expansion entirely.
    await waitFor(() => expect(result.current.scopeRows[0]?.expanded).toBe(true));
  });

  it('returns void from the handlers the view wires to onClick', async () => {
    const { result, ctrl } = await mountBridge();
    await waitFor(() => expect(result.current.settings).toBeTruthy());

    // Each is `void`-wrapped, so a view can use it as an event handler without a
    // floating-promise lint or an unhandled rejection.

    // `act` around the CALLS, not the assertions: each one starts a mutation synchronously and
    // that write fans straight out to the mounted hook. The return values are still what is
    // asserted, unchanged, and the trailing drain lets the work land inside the case rather
    // than under whatever runs next.
    const returned: unknown[] = [];
    act(() => {
      returned.push(
        result.current.handleRegenerateToken(),
        result.current.handleToggleScopeRestricted(),
        result.current.handleToggleConnectionScope('c1'),
        result.current.handleToggleDatabaseScope('c1', 'shop')
      );
    });
    expect(returned).toEqual([undefined, undefined, undefined, undefined]);

    await act(async () => {
      await ctrl.waitForIdle();
    });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    await waitFor(() => expect(result.current.settings).toBeTruthy());
    const first = result.current;

    // A snippet that is not the one already selected, so something genuinely moves.
    const other = result.current.snippets.find((s) => s.id !== result.current.activeSnippet)!;
    await act(async () => result.current.setActiveSnippet(other.id));
    await waitFor(() => expect(result.current).not.toBe(first));
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await waitFor(() => expect(result.current.settings).toBeTruthy());
    const first = result.current;

    rerender();
    // The six `useCallback`s are keyed on `api`, which does not move.
    expect(result.current).toBe(first);
  });
});

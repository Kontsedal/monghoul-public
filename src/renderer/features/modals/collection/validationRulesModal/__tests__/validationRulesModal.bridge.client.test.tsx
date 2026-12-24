/**
 * A **bridge** test for `validationRulesModal`: the unwrap layer between the controller's signals
 * and the plain-value controller the view renders.
 *
 * This is the one bridge in the app that **reshapes** an olas subscription into the view's older
 * contract rather than passing values straight through: `useQuery(api.validation)` becomes
 * `isLoading` / `isError` / `errorMessage` / `refetch` / `queryData`, with the error narrowed from
 * `unknown` to a string the view can render. Those derivations exist only here, so nothing else
 * covers them.
 *
 * The three `useCallback`s (`refetch`, `handleSave`, `handleRemove`) are void-wrappers so the view
 * gets `() => void` per click rather than a floating promise. `refetch` is keyed on
 * `validation.refetch`, which is safe because `useQuery` returns the *subscription's* own
 * `refetch` rather than minting one per render. If that changed, the outer memo would rebuild on
 * every render, which the last test catches.
 *
 * What the cases guard:
 *
 * 1. `isError` must not be derived as `validation.status === 'success'`: the modal would show its
 *    error state on a good load and hide the real failure.
 * 2. `errorMessage` must not be narrowed to `null` unconditionally ("surfaces the reason a load
 *    failed"): the retry panel would appear with no reason on it.
 * 3. `handleSave` must not be wired to `api.handleRemove` ("saves the edited rules"): Save would
 *    drop the collection's validation instead of updating it.
 * 4. `refetch` must stay memoised ("keeps the same object across a render that changed nothing"),
 *    the memo-defeat class this directory's bridge tests exist to catch.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useValidationRulesBridge } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.bridge';
import {
  type ValidationRulesControllerProps,
  validationRulesController
} from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.controller';
import type { CollectionValidation } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.types';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const VALIDATOR = { $jsonSchema: { bsonType: 'object', required: ['email'] } };

const SERVER_STATE = {
  validator: VALIDATOR,
  validationLevel: 'strict',
  validationAction: 'error'
} as unknown as CollectionValidation;

type Call = { procedure: string; input: unknown };

function makeDeps(opts?: {
  confirmed?: boolean;
  fail?: string;
  serverState?: CollectionValidation;
  /** The query never resolves — the "before the first fetch lands" state. */
  pending?: boolean;
  /** The query rejects — the retry-panel state. */
  loadError?: string;
  /** The procedure answers nothing at all, which the bridge has to normalise. */
  returnsNothing?: boolean;
}) {
  const server = { current: opts?.serverState ?? SERVER_STATE };
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const confirm = { ask: vi.fn(async (_options: unknown) => opts?.confirmed ?? true) };
  let fetches = 0;

  const record = (procedure: string) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input });
      if (opts?.fail === procedure) throw new Error('server said no');
      return { success: true };
    }
  });

  const getValidation = {
    query: async () => {
      fetches++;
      if (opts?.pending) return new Promise<CollectionValidation>(() => {});
      if (opts?.loadError !== undefined) throw new Error(opts.loadError);
      if (opts?.returnsNothing) return undefined as unknown as CollectionValidation;
      return server.current;
    }
  };

  const deps = {
    trpc: {
      connectionTree: {
        getCollectionValidation: getValidation,
        updateCollectionValidation: record('updateCollectionValidation'),
        removeCollectionValidation: record('removeCollectionValidation')
      },
      // The re-list after a save: the collections listed through the catalog.
      providerCatalog: {
        listChildren: {
          query: async (input: unknown) => {
            calls.push({ procedure: 'providerCatalog.listChildren', input });
            return {
              items: [],
              nextToken: null,
              observedAt: 0,
              complete: true,
              listing: { state: 'complete', listedAt: 0 }
            };
          }
        }
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    confirm,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog: {} as never,
    formatter: {} as never,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls, toast, modals, confirm, server, fetchCount: () => fetches };
}

const baseProps: ValidationRulesControllerProps = {
  connectionId: 'conn-1',
  connectionName: 'Local MongoDB',
  dbName: 'shop',
  collectionName: 'orders',
  modalId: 'modal-1'
};

/**
 * The root's uncaught-error sink, as the app wires it.
 *
 * Without an `onError`, olas falls back to its own console dump. The errors it would print come
 * from the *previous* case's controller, which this file never disposes, refetching on a later
 * invalidate (each carries `Error: not authorized on shop`, the `loadError` fixture, under the
 * name of another case). Routing them here keeps the output clean and the errors inspectable.
 */
let rootErrors: unknown[] = [];

/**
 * Mounts the bridge and DRAINS the controller's in-flight queries inside `act`:
 * `createTestController` starts the controller's reads at construction, and `renderHook` returns
 * the moment React commits, so on a case that does not itself await, those promises resolve after
 * the test body has returned and re-render the mounted hook outside `act`. `createTestController`
 * returns a `Root<Api>`, so `waitForIdle()` is the same drain the app root offers.
 *
 * **`pending: true` skips the drain, and must.** That option holds `getCollectionValidation`
 * unresolved forever so a case can observe the pre-resolution state, and draining would sit on
 * `waitForIdle()` until the case times out. Nothing resolves there, so nothing can re-render
 * outside `act` either.
 */
const mountBridge = async (opts?: Parameters<typeof makeDeps>[0]) => {
  const harness = makeDeps(opts);
  rootErrors = [];
  const ctrl = createTestController(validationRulesController, {
    deps: harness.deps as never,
    props: baseProps,
    onError: (err) => {
      rootErrors.push(err);
    }
  });
  const view = renderHook(() => useValidationRulesBridge(ctrl.api));
  if (!opts?.pending) {
    await act(async () => {
      await ctrl.waitForIdle();
    });
  }
  return { ...view, ...harness, ctrl };
};

/**
 * Drain, then give the queue one macrotask, then drain again.
 *
 * `waitForIdle()` alone is not enough after a fire-and-forget action: a mutation settling
 * schedules the refetch that follows it, so the first drain can return between the two. The
 * macrotask lets that second wave start, and the second drain waits for it.
 */
const settle = async (ctrl: { waitForIdle: () => Promise<void> }) => {
  await act(async () => {
    await ctrl.waitForIdle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await ctrl.waitForIdle();
  });
};

const loaded = async (result: { current: { isLoading: boolean } }) =>
  waitFor(() => expect(result.current.isLoading).toBe(false));

describe('useValidationRulesBridge', () => {
  it('passes the collection identity through untouched', async () => {
    const { result } = await mountBridge();

    expect(result.current.connectionName).toBe('Local MongoDB');
    expect(result.current.dbName).toBe('shop');
    expect(result.current.collectionName).toBe('orders');
    expect(result.current.modalId).toBe('modal-1');
  });

  describe('the query, reshaped into the view’s older contract', () => {
    it('reports loading before the first fetch lands', async () => {
      const { result } = await mountBridge({ pending: true });

      expect(result.current.isLoading).toBe(true);
      expect(result.current.isError).toBe(false);
      expect(result.current.queryData).toBeNull();
    });

    it('hands over the server state once it lands', async () => {
      const { result } = await mountBridge();

      await loaded(result);
      expect(result.current.isError).toBe(false);
      expect(result.current.errorMessage).toBeNull();
      expect(result.current.queryData).toMatchObject({ validationLevel: 'strict' });
    });

    it('surfaces the reason a load failed', async () => {
      const { result } = await mountBridge({ loadError: 'not authorized on shop' });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.errorMessage).toBe('not authorized on shop');
      expect(result.current.queryData).toBeNull();
      // Deliberately NOT asserted through `rootErrors`: a rejected read is query *state*, so
      // it reaches `isError` above rather than the root's uncaught-error sink.
    });

    it('normalises an absent result to null rather than undefined', async () => {
      const { result } = await mountBridge({ returnsNothing: true });

      await loaded(result);
      // `queryData` is `validation.data ?? null`. The view branches on `=== null`,
      // so an `undefined` reaching it would slip past that check.
      expect(result.current.queryData).toBeNull();
    });

    it('retries through the refetch the view puts on its error panel', async () => {
      const { result, fetchCount } = await mountBridge();
      await loaded(result);
      const before = fetchCount();

      await act(async () => result.current.refetch());

      await waitFor(() => expect(fetchCount()).toBeGreaterThan(before));
    });

    it('returns void from refetch, so the view never holds a floating promise', async () => {
      const { result, ctrl } = await mountBridge();
      await loaded(result);

      // `act` around the CALL, not the assertion: `refetch()` flips `isFetching` synchronously,
      // and that write fans straight out to the mounted hook. The return value is still what is
      // asserted, unchanged.
      let returned: unknown = 'not called';
      act(() => {
        returned = result.current.refetch();
      });
      expect(returned).toBeUndefined();

      // The point of the assertion is that the promise is dropped on the floor — but it is
      // still in flight, so let it land inside the case rather than under the next one.
      await settle(ctrl);
    });
  });

  describe('the form, seeded from the server', () => {
    it('derives its fields from the server state', async () => {
      const { result } = await mountBridge();
      await loaded(result);

      expect(result.current.validationLevel).toBe('strict');
      expect(result.current.validationAction).toBe('error');
      expect(result.current.validatorJSON).toContain('$jsonSchema');
      expect(result.current.hasChanges).toBe(false);
      expect(result.current.hasValidator).toBe(true);
      expect(result.current.isActive).toBe(true);
    });

    it('marks the form dirty once a level is chosen', async () => {
      const { result } = await mountBridge();
      await loaded(result);

      await act(async () => result.current.handleLevelChange('moderate'));

      expect(result.current.validationLevel).toBe('moderate');
      expect(result.current.hasChanges).toBe(true);
    });

    it('round-trips the action', async () => {
      const { result } = await mountBridge();
      await loaded(result);

      await act(async () => result.current.handleActionChange('warn'));

      expect(result.current.validationAction).toBe('warn');
    });

    it('reports a JSON error as the validator is typed, without blocking typing', async () => {
      const { result } = await mountBridge();
      await loaded(result);

      await act(async () => result.current.handleValidatorChange('{ not json'));

      expect(result.current.validatorJSON).toBe('{ not json');
      await waitFor(() => expect(result.current.jsonError).not.toBeNull());
    });

    it('clears the JSON error once the text parses again', async () => {
      const { result } = await mountBridge();
      await loaded(result);
      await act(async () => result.current.handleValidatorChange('{ not json'));
      await waitFor(() => expect(result.current.jsonError).not.toBeNull());

      await act(async () => result.current.handleValidatorChange('{ "a": 1 }'));

      await waitFor(() => expect(result.current.jsonError).toBeNull());
    });

    it('drops a template into the editor', async () => {
      const { result } = await mountBridge();
      await loaded(result);

      await act(async () => result.current.handleInsertTemplate());

      expect(result.current.hasChanges).toBe(true);
      expect(result.current.validatorJSON).toContain('$jsonSchema');
    });
  });

  describe('the void-wrapped actions', () => {
    it('saves the edited rules', async () => {
      const { result, calls } = await mountBridge();
      await loaded(result);
      await act(async () => result.current.handleLevelChange('moderate'));

      await act(async () => result.current.handleSave());

      await waitFor(() =>
        expect(calls.some((c) => c.procedure === 'updateCollectionValidation')).toBe(true)
      );
      expect(calls.find((c) => c.procedure === 'updateCollectionValidation')?.input).toMatchObject({
        validationLevel: 'moderate'
      });
    });

    it('removes the rules after the confirm', async () => {
      const { result, calls, confirm } = await mountBridge();
      await loaded(result);

      await act(async () => result.current.handleRemove());

      expect(confirm.ask).toHaveBeenCalled();
      await waitFor(() =>
        expect(calls.some((c) => c.procedure === 'removeCollectionValidation')).toBe(true)
      );
    });

    it('does nothing when the confirm is declined', async () => {
      const { result, calls } = await mountBridge({ confirmed: false });
      await loaded(result);

      await act(async () => result.current.handleRemove());

      expect(calls.some((c) => c.procedure === 'removeCollectionValidation')).toBe(false);
    });

    it('returns void from both, so the view never holds a floating promise', async () => {
      const { result, ctrl } = await mountBridge();
      await loaded(result);

      // `act` around the CALLS, not the assertions: both start a mutation synchronously, and
      // that write fans straight out to the mounted hook. The return values are still what is
      // asserted, unchanged.
      let saved: unknown = 'not called';
      let removed: unknown = 'not called';
      act(() => {
        saved = result.current.handleSave();
        removed = result.current.handleRemove();
      });
      expect(saved).toBeUndefined();
      expect(removed).toBeUndefined();

      // Both are still running — the assertion is that their promise is dropped, not that the
      // work is. Let them land inside the case rather than under the next one.
      await settle(ctrl);
    });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    await loaded(result);
    const first = result.current;

    await act(async () => result.current.handleLevelChange('moderate'));

    expect(result.current).not.toBe(first);
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await loaded(result);
    const first = result.current;

    rerender();
    // `refetch` is keyed on `validation.refetch`. `useQuery` returns the subscription's
    // own method rather than minting one per render, so the callback — and with it the
    // outer memo — holds. A per-render `refetch` identity would fail here.
    expect(result.current).toBe(first);
  });
});

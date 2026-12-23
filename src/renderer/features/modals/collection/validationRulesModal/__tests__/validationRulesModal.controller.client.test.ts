/**
 * Controller tests for the validation rules modal.
 *
 * `connectionTree.getCollectionValidation` is olas-owned and the controller subscribes with
 * `createQuery`, so the "server state" is driven by the fake
 * `deps.trpc.connectionTree.getCollectionValidation.query` (resolved via `flush()`). The
 * controller's own writes invalidate the key directly, pinned by spying on
 * `collectionValidationQuery.invalidate`.
 *
 * `isLoading` / `isError` / `errorMessage` / `refetch` come from the bridge, which unwraps the
 * subscription. The constants and pure derivations are tested in
 * `validationRulesModal.helpers.client.test.ts`.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { collectionValidationQuery } from '@renderer/data/queries/connections/connectionTree';
import {
  type ValidationRulesControllerProps,
  validationRulesController
} from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.controller';
import { DEFAULT_VALIDATOR } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.helpers';
import type { CollectionValidation } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.types';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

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
}) {
  const server = { current: opts?.serverState ?? SERVER_STATE };
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const confirm = { ask: vi.fn(async (_options: unknown) => opts?.confirmed ?? true) };

  const record = (procedure: string) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input });
      if (opts?.fail === procedure) throw new Error('server said no');
      return { success: true };
    }
  });

  const getValidation = {
    query: opts?.pending
      ? () => new Promise<CollectionValidation>(() => {})
      : async () => server.current
  };

  const deps = {
    trpc: {
      connectionTree: {
        getCollectionValidation: getValidation,
        updateCollectionValidation: record('updateCollectionValidation'),
        removeCollectionValidation: record('removeCollectionValidation')
      },
      // The re-list after a write: the listing carries each collection's validation.
      providerCatalog: {
        listChildren: {
          query: async (input: unknown) => {
            calls.push({ procedure: 'listChildren', input });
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

  return { deps, calls, toast, modals, confirm, server };
}

const baseProps: ValidationRulesControllerProps = {
  connectionId: 'conn-1',
  connectionName: 'Local MongoDB',
  dbName: 'shop',
  collectionName: 'orders',
  modalId: 'modal-1'
};

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

/** Create without waiting for the fetch — for the "before it resolves" state. */
function createC(deps: Record<string, unknown>) {
  return createTestController(validationRulesController, {
    deps: deps as never,
    props: baseProps
  });
}

/** Create and wait for the initial `getCollectionValidation` to land. */
async function ready(deps: Record<string, unknown>) {
  const c = createC(deps);
  await flush();
  return c;
}

const procedures = (calls: Call[]) => calls.map((call) => call.procedure);

// The controller invalidates its own key after a write. Keep it a no-op resolve
// so no test depends on the refetch it would trigger (the mid-edit test drives a
// refetch explicitly), and so a `pending` fetcher can't hang the awaited invalidate.
let invalidateSpy: MockInstance;
beforeEach(() => {
  invalidateSpy = vi.spyOn(collectionValidationQuery, 'invalidate').mockResolvedValue(undefined);
});
afterEach(() => {
  invalidateSpy.mockRestore();
});

describe('validationRulesController — the form mirrors the server until edited', () => {
  it('shows off/error/blank before the query resolves', () => {
    const { deps } = makeDeps({ pending: true });
    const c = createC(deps);
    expect(c.api.validationLevel.value).toBe('off');
    expect(c.api.validationAction.value).toBe('error');
    expect(c.api.validatorJSON.value).toBe('');
    expect(c.api.hasChanges.value).toBe(false);
    expect(c.api.hasValidator.value).toBe(false);
    expect(c.api.isActive.value).toBe(false);
    c.dispose();
  });

  it('fills in from the server, pretty-printing the validator', async () => {
    const { deps } = makeDeps();
    const c = await ready(deps);
    expect(c.api.validationLevel.value).toBe('strict');
    expect(c.api.validatorJSON.value).toBe(JSON.stringify(VALIDATOR, null, 2));
    expect(c.api.hasChanges.value).toBe(false);
    expect(c.api.hasValidator.value).toBe(true);
    expect(c.api.isActive.value).toBe(true);
    c.dispose();
  });

  it('is not "active" when rules exist but the level is off', async () => {
    const { deps } = makeDeps({
      serverState: { ...SERVER_STATE, validationLevel: 'off' } as CollectionValidation
    });
    const c = await ready(deps);
    expect(c.api.hasValidator.value).toBe(true);
    expect(c.api.isActive.value).toBe(false);
    c.dispose();
  });

  it('each edit marks changes and leaves the rest of the form alone', async () => {
    const { deps } = makeDeps();
    const c = await ready(deps);

    c.api.handleLevelChange('moderate');
    expect(c.api.validationLevel.value).toBe('moderate');
    expect(c.api.validationAction.value).toBe('error');
    expect(c.api.hasChanges.value).toBe(true);

    c.api.handleActionChange('warn');
    expect(c.api.validationAction.value).toBe('warn');
    expect(c.api.validationLevel.value).toBe('moderate');
    c.dispose();
  });

  it('a refetch landing mid-edit does not clobber the edit', async () => {
    // A background refetch must not replace the user's JSON or reset `hasChanges`. The subscription
    // drives `serverState`, but the form derives from `edits` once set.
    const { deps, server } = makeDeps();
    const c = await ready(deps);
    c.api.handleValidatorChange('{"$jsonSchema":{"bsonType":"array"}}');

    server.current = { ...SERVER_STATE, validationLevel: 'moderate' } as CollectionValidation;
    await c.api.validation.refetch();
    await flush();

    expect(c.api.validatorJSON.value).toBe('{"$jsonSchema":{"bsonType":"array"}}');
    expect(c.api.validationLevel.value).toBe('strict');
    expect(c.api.hasChanges.value).toBe(true);
    // The badge still reports what the server says, not the edit.
    expect(c.api.serverState.value?.validationLevel).toBe('moderate');
    c.dispose();
  });

  it('inserting the template fills the textarea and marks changes', () => {
    const { deps } = makeDeps({ pending: true });
    const c = createC(deps);

    c.api.handleInsertTemplate();

    expect(c.api.validatorJSON.value).toBe(DEFAULT_VALIDATOR);
    expect(c.api.hasChanges.value).toBe(true);
    c.dispose();
  });
});

describe('validationRulesController — the JSON error lags the textarea', () => {
  it('says nothing until the typing settles, then reports the parser message', async () => {
    vi.useFakeTimers();
    const { deps } = makeDeps({ pending: true });
    const c = createC(deps);

    c.api.handleValidatorChange('{invalid');
    expect(c.api.jsonError.value).toBe(null);

    await vi.advanceTimersByTimeAsync(400);
    expect(c.api.jsonError.value).toBeTruthy();
    c.dispose();
    vi.useRealTimers();
  });

  it('clears once the text parses, and for a blank textarea', async () => {
    vi.useFakeTimers();
    const { deps } = makeDeps({ pending: true });
    const c = createC(deps);

    c.api.handleValidatorChange('{invalid');
    await vi.advanceTimersByTimeAsync(400);
    expect(c.api.jsonError.value).toBeTruthy();

    c.api.handleValidatorChange('{"a":1}');
    await vi.advanceTimersByTimeAsync(400);
    expect(c.api.jsonError.value).toBe(null);

    c.api.handleValidatorChange('   ');
    await vi.advanceTimersByTimeAsync(400);
    expect(c.api.jsonError.value).toBe(null);
    c.dispose();
    vi.useRealTimers();
  });

  it('a burst of keystrokes only reports the last one', async () => {
    vi.useFakeTimers();
    const { deps } = makeDeps({ pending: true });
    const c = createC(deps);

    c.api.handleValidatorChange('{');
    await vi.advanceTimersByTimeAsync(100);
    c.api.handleValidatorChange('{"a"');
    await vi.advanceTimersByTimeAsync(100);
    c.api.handleValidatorChange('{"a":1}');
    expect(c.api.jsonError.value).toBe(null);

    await vi.advanceTimersByTimeAsync(400);
    expect(c.api.jsonError.value).toBe(null);
    c.dispose();
    vi.useRealTimers();
  });

  it('inserting the template clears a stale error immediately', async () => {
    vi.useFakeTimers();
    const { deps } = makeDeps({ pending: true });
    const c = createC(deps);
    c.api.handleValidatorChange('{invalid');
    await vi.advanceTimersByTimeAsync(400);
    expect(c.api.jsonError.value).toBeTruthy();

    c.api.handleInsertTemplate();

    // Flushed, not waited out: the template is valid by construction.
    expect(c.api.jsonError.value).toBe(null);
    c.dispose();
    vi.useRealTimers();
  });
});

describe('validationRulesController — saving', () => {
  it('sends the parsed validator with the level and action, then closes', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = await ready(deps);
    c.api.handleLevelChange('moderate');
    c.api.handleActionChange('warn');

    await c.api.handleSave();

    expect(calls[0]).toEqual({
      procedure: 'updateCollectionValidation',
      input: {
        connectionId: 'conn-1',
        dbName: 'shop',
        collectionName: 'orders',
        validator: VALIDATOR,
        validationLevel: 'moderate',
        validationAction: 'warn'
      }
    });
    expect(toast.success).toHaveBeenCalledWith('Validation rules updated successfully');
    expect(invalidateSpy).toHaveBeenCalledWith('conn-1', 'shop', 'orders');
    expect(modals.close).toHaveBeenCalledWith('modal-1');
    c.dispose();
  });

  it('drops the dirty flag, so the form goes back to following the server', async () => {
    const { deps } = makeDeps();
    const c = await ready(deps);
    c.api.handleLevelChange('moderate');

    await c.api.handleSave();

    expect(c.api.hasChanges.value).toBe(false);
    expect(c.api.validationLevel.value).toBe('strict');
    c.dispose();
  });

  it('sends an empty validator when the textarea is blank and there are no rules', async () => {
    // Nothing to clear, so this is a plain level/action change and still goes through the
    // update — the removal path below would force the level back to `off`.
    const { deps, calls } = makeDeps({ pending: true });
    const c = createC(deps);
    c.api.handleLevelChange('off');

    await c.api.handleSave();

    expect((calls[0]!.input as { validator: unknown }).validator).toEqual({});
    c.dispose();
  });

  it('clearing the textarea over EXISTING rules saves as a removal, once confirmed', async () => {
    // `updateCollectionValidation` omits an empty validator from its `collMod`, so sending `{}`
    // would leave the rules on the collection while the modal closed as if it had cleared them. The
    // save has to go through `removeCollectionValidation` instead.
    const { deps, calls, toast, modals, confirm } = makeDeps();
    const c = await ready(deps);
    c.api.handleValidatorChange('   ');

    await c.api.handleSave();

    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Remove Validation Rules' })
    );
    expect(calls[0]).toEqual({
      procedure: 'removeCollectionValidation',
      input: { connectionId: 'conn-1', dbName: 'shop', collectionName: 'orders' }
    });
    expect(calls.map((call) => call.procedure)).not.toContain('updateCollectionValidation');
    expect(toast.success).toHaveBeenCalledWith('Validation rules removed');
    expect(c.api.hasChanges.value).toBe(false);
    expect(invalidateSpy).toHaveBeenCalledWith('conn-1', 'shop', 'orders');
    // Save closes, where the Remove button leaves the modal open.
    expect(modals.close).toHaveBeenCalledWith('modal-1');
    c.dispose();
  });

  it('declining that confirmation writes nothing and keeps the cleared text', async () => {
    const { deps, calls, toast, modals } = makeDeps({ confirmed: false });
    const c = await ready(deps);
    c.api.handleValidatorChange('');

    await c.api.handleSave();

    expect(calls).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.hasChanges.value).toBe(true);
    c.dispose();
  });

  it('refuses unparseable JSON without calling the server', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = await ready(deps);
    c.api.handleValidatorChange('{invalid');

    await c.api.handleSave();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Invalid JSON in validator');
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('validates what is on screen even inside the debounce window', async () => {
    // `handleSave` reads the raw text, not the lagged copy.
    const { deps, calls } = makeDeps();
    const c = await ready(deps);
    c.api.handleValidatorChange('{"$jsonSchema":{"bsonType":"array"}}');

    await c.api.handleSave();

    expect((calls[0]!.input as { validator: unknown }).validator).toEqual({
      $jsonSchema: { bsonType: 'array' }
    });
    c.dispose();
  });

  it('lists the collections again through the catalog so the sidebar badge updates', async () => {
    const { deps, calls } = makeDeps();
    const c = await ready(deps);

    await c.api.handleSave();

    // `refreshTree()` is fire-and-forget by design; the listing's commit re-reads the catalog
    // reads, so the modal asks for nothing more.
    await vi.waitFor(() =>
      expect(procedures(calls)).toEqual(['updateCollectionValidation', 'listChildren'])
    );
    expect(calls[1]?.input).toMatchObject({
      parent: { kind: 'database', database: 'shop' },
      refresh: true
    });
    c.dispose();
  });

  it('keeps the modal open and the edits intact when the server rejects', async () => {
    const { deps, toast, modals } = makeDeps({ fail: 'updateCollectionValidation' });
    const c = await ready(deps);
    c.api.handleLevelChange('moderate');

    await c.api.handleSave();

    expect(toast.error).toHaveBeenCalledWith('Failed to set validation rules', {
      detail: 'server said no'
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.hasChanges.value).toBe(true);
    c.dispose();
  });
});

describe('validationRulesController — removing', () => {
  it('names the collection in the confirmation', async () => {
    const { deps, confirm } = makeDeps();
    const c = await ready(deps);

    await c.api.handleRemove();

    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Remove Validation Rules',
        message: expect.stringContaining('"orders"')
      })
    );
    c.dispose();
  });

  it('removes, refreshes, and leaves the modal open', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = await ready(deps);
    c.api.handleLevelChange('moderate');

    await c.api.handleRemove();

    expect(calls[0]).toEqual({
      procedure: 'removeCollectionValidation',
      input: { connectionId: 'conn-1', dbName: 'shop', collectionName: 'orders' }
    });
    expect(toast.success).toHaveBeenCalledWith('Validation rules removed');
    expect(c.api.hasChanges.value).toBe(false);
    expect(invalidateSpy).toHaveBeenCalledWith('conn-1', 'shop', 'orders');
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('does nothing when the user declines', async () => {
    const { deps, calls, toast } = makeDeps({ confirmed: false });
    const c = await ready(deps);

    await c.api.handleRemove();

    expect(calls).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
    c.dispose();
  });

  it('reports a rejection and keeps the form as it was', async () => {
    const { deps, toast } = makeDeps({ fail: 'removeCollectionValidation' });
    const c = await ready(deps);
    c.api.handleLevelChange('moderate');

    await c.api.handleRemove();

    expect(toast.error).toHaveBeenCalledWith('Failed to remove validation', {
      detail: 'server said no'
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(c.api.hasChanges.value).toBe(true);
    c.dispose();
  });
});

describe('validationRulesController — misc', () => {
  it('is not pending at rest', async () => {
    const { deps } = makeDeps();
    const c = await ready(deps);
    expect(c.api.isPending.value).toBe(false);
    c.dispose();
  });

  it('closeModal closes whatever id the view passes', async () => {
    const { deps, modals } = makeDeps();
    const c = await ready(deps);
    c.api.closeModal('modal-1');
    expect(modals.close).toHaveBeenCalledWith('modal-1');
    c.dispose();
  });
});

/**
 * Controller tests for the create-collection modal: a plain function over `ctx.deps`, so no
 * provider stack is needed.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  catalogDescriptionsQuery,
  catalogListQuery
} from '@renderer/data/queries/catalog/providerCatalog';
import { createCollectionModalController } from '@renderer/features/modals/collection/createCollectionModal/createCollectionModal.controller';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/** Enough of a profile row for `adminProtection` (served by `fakeProfileRoutes`). */
type TestConnection = {
  id: string;
  name: string;
  writeProtection?: { enabled?: boolean; protectedDatabases?: string[] };
};

function makeDeps(
  createCollection?: (input: unknown) => Promise<unknown>,
  opts?: { connections?: TestConnection[]; confirm?: boolean }
) {
  const calls: Array<Record<string, unknown>> = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const confirmAsk = vi.fn(async (_input: unknown) => opts?.confirm ?? true);
  const deps = {
    trpc: {
      providerProfiles: fakeProfileRoutes(() => opts?.connections ?? []),
      connectionTree: {
        createCollection: {
          mutate: async (input: unknown) => {
            calls.push(input as Record<string, unknown>);
            return createCollection ? await createCollection(input) : undefined;
          }
        }
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    confirm: { ask: confirmAsk },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;
  return { deps, calls, toast, modals, confirmAsk };
}

/** Let the profiles subscription (a list read, then a view read per row) land. */
const flush = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve();
};

const props = {
  connectionId: 'c1',
  connectionName: 'Local',
  dbName: 'shop',
  modalId: 'm1'
};

const make = (deps: Record<string, unknown>) =>
  createTestController(createCollectionModalController, { deps: deps as never, props });

/**
 * The tree refresh this modal fires after its write. `connectionTree.get` is olas-owned, so the
 * seam is the query handle itself, spied at module scope with a per-test reset (a spy created
 * inside the deps factory would accumulate calls across tests). That keeps the assertions about
 * *what the controller asks for* rather than about a fetch.
 */
/** The database's list and its details: the catalog reads the write changed. */
let invalidateTree: MockInstance;
let invalidateDetails: MockInstance;
beforeEach(() => {
  invalidateTree = vi.spyOn(catalogListQuery, 'invalidate').mockResolvedValue(undefined);
  invalidateDetails = vi.spyOn(catalogDescriptionsQuery, 'invalidate').mockResolvedValue(undefined);
});
afterEach(() => {
  invalidateTree.mockRestore();
  invalidateDetails.mockRestore();
});

describe('createCollectionModalController', () => {
  it('starts empty and not submittable', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.collectionName.value).toBe('');
    expect(c.api.canCreate.value).toBe(false);
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });

  it('becomes submittable once a non-blank name is typed', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.collectionName.set('   ');
    expect(c.api.canCreate.value).toBe(false);
    c.api.collectionName.set('orders');
    expect(c.api.canCreate.value).toBe(true);
    c.dispose();
  });

  it('creates, refreshes the legacy cache, toasts, and closes', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = make(deps);
    c.api.collectionName.set('  orders  ');

    await c.api.submit();

    expect(calls).toEqual([{ connectionId: 'c1', dbName: 'shop', collectionName: 'orders' }]);
    expect(invalidateTree).toHaveBeenCalledTimes(1);
    expect(invalidateTree).toHaveBeenCalledWith('c1', 'shop');
    expect(invalidateDetails).toHaveBeenCalledWith('c1', 'shop');
    expect(toast.success).toHaveBeenCalledWith('Collection "orders" created');
    expect(modals.close).toHaveBeenCalledWith('m1');
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });

  it('rejects a blank name without calling the server', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = make(deps);
    c.api.collectionName.set('   ');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please enter a collection name');
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('rejects invalid characters without calling the server', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.collectionName.set('bad name!');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith(
      'Collection name can only contain letters, numbers, underscores, hyphens, and dots'
    );
    c.dispose();
  });

  it('accepts dots, hyphens and underscores', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.collectionName.set('my-coll.v2_final');
    await c.api.submit();
    expect(calls).toHaveLength(1);
    c.dispose();
  });

  it('on failure: prefixed toast, no cache refresh, modal stays open, submitting resets', async () => {
    const { deps, toast, modals } = makeDeps(async () => {
      throw new Error('already exists');
    });
    const c = make(deps);
    c.api.collectionName.set('orders');

    await c.api.submit();

    // The `errorPrefix` convention.
    expect(toast.error).toHaveBeenCalledWith('Failed to create collection', {
      detail: 'already exists'
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidateTree).not.toHaveBeenCalled();
    expect(invalidateDetails).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });

  it('close() closes by the id it was opened with', () => {
    const { deps, modals } = makeDeps();
    const c = make(deps);
    c.api.close();
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });
});

/**
 * Creating destroys nothing, but a connection marked write-protected refuses every write by
 * default, and a new collection inside a protected database is a write.
 */
describe('createCollectionModalController — a write-protected database', () => {
  const protectedConnection: TestConnection[] = [
    { id: 'c1', name: 'Prod-EU', writeProtection: { enabled: true, protectedDatabases: ['shop'] } }
  ];

  it('asks first, naming the connection, and carries the flag when confirmed', async () => {
    const { deps, calls, confirmAsk } = makeDeps(undefined, {
      connections: protectedConnection,
      confirm: true
    });
    const c = make(deps);
    await flush();
    c.api.collectionName.set('orders');

    await c.api.submit();

    expect(confirmAsk).toHaveBeenCalledOnce();
    const asked = confirmAsk.mock.calls[0]?.[0] as {
      message: string;
      variant?: string;
      protection?: { connectionName: string; dbName: string; collectionName?: string };
    };
    // The scope is STRUCTURED, not a sentence: `ConfirmProvider` draws it as a labelled strip above
    // the question. See `ConfirmProtection`.
    expect(asked.protection).toMatchObject({ connectionName: 'Prod-EU', dbName: 'shop' });
    expect(asked.variant).toBe('danger');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.['bypassWriteProtection']).toBe(true);
    c.dispose();
  });

  it('creates nothing when the dialog is declined', async () => {
    const { deps, calls, modals } = makeDeps(undefined, {
      connections: protectedConnection,
      confirm: false
    });
    const c = make(deps);
    await flush();
    c.api.collectionName.set('orders');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });

  /** A database the protection does not name is not protected, and neither is the new collection. */
  it('asks nothing, and sends no flag, when the database is outside the scope', async () => {
    const { deps, calls, confirmAsk } = makeDeps(undefined, {
      connections: [
        {
          id: 'c1',
          name: 'Prod-EU',
          writeProtection: { enabled: true, protectedDatabases: ['ops'] }
        }
      ]
    });
    const c = make(deps);
    await flush();
    c.api.collectionName.set('orders');

    await c.api.submit();

    expect(confirmAsk).not.toHaveBeenCalled();
    // `undefined`, never `false`. The fake `mutate` sees the key because this is a direct call;
    // JSON drops an `undefined` value, so nothing reaches the sidecar.
    expect(calls[0]?.['bypassWriteProtection']).toBeUndefined();
    c.dispose();
  });
});

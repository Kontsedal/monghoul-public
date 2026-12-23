import { createTestController } from '@kontsedal/olas-core/testing';
import { catalogListQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { createDatabaseModalController } from '@renderer/features/modals/database/createDatabaseModal/createDatabaseModal.controller';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/** Enough of a profile row for `adminProtection` (served by `fakeProfileRoutes`). */
type TestConnection = {
  id: string;
  name: string;
  writeProtection?: { enabled?: boolean; protectedCollections?: string[] };
};

function makeDeps(
  create?: (input: unknown) => Promise<unknown>,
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
        createDatabase: {
          mutate: async (input: unknown) => {
            calls.push(input as Record<string, unknown>);
            return create ? await create(input) : undefined;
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

const props = { connectionId: 'c1', connectionName: 'Local', modalId: 'm1' };

const make = (deps: Record<string, unknown>) =>
  createTestController(createDatabaseModalController, { deps: deps as never, props });

/**
 * The tree refresh this modal fires after its write. `connectionTree.get` is olas-owned, so the
 * seam is the query handle itself, spied at module scope with a per-test reset (a spy created
 * inside the deps factory would accumulate calls across tests). That keeps the assertions about
 * *what the controller asks for* rather than about a fetch.
 */
let invalidateTree: MockInstance;
beforeEach(() => {
  // The connection's list and the new database's list.
  invalidateTree = vi.spyOn(catalogListQuery, 'invalidate').mockResolvedValue(undefined);
});
afterEach(() => {
  invalidateTree.mockRestore();
});

describe('createDatabaseModalController', () => {
  it('starts empty and not submittable', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.dbName.value).toBe('');
    expect(c.api.collectionName.value).toBe('');
    expect(c.api.canCreate.value).toBe(false);
    c.dispose();
  });

  it('only the database name gates submission', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.collectionName.set('orders');
    expect(c.api.canCreate.value).toBe(false);
    c.api.dbName.set('shop');
    expect(c.api.canCreate.value).toBe(true);
    c.dispose();
  });

  it('defaults the initial collection to _init when left blank', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = make(deps);
    c.api.dbName.set('shop');

    await c.api.submit();

    expect(calls).toEqual([{ connectionId: 'c1', dbName: 'shop', collectionName: '_init' }]);
    expect(invalidateTree).toHaveBeenCalledTimes(2);
    expect(invalidateTree).toHaveBeenCalledWith('c1', null);
    expect(invalidateTree).toHaveBeenCalledWith('c1', 'shop');
    expect(toast.success).toHaveBeenCalledWith('Database "shop" created');
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });

  it('sends the initial collection as given', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.dbName.set('shop');
    c.api.collectionName.set('orders');

    await c.api.submit();

    expect(calls).toEqual([{ connectionId: 'c1', dbName: 'shop', collectionName: 'orders' }]);
    c.dispose();
  });

  it('trims a padded collection name rather than rejecting it', async () => {
    // The character rule runs on the trimmed value: a pasted "  orders  " must not fail with "can
    // only contain letters, numbers, …", a rule it obeys once the padding is gone. Both names are
    // trimmed before the rules.
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.dbName.set('shop');
    c.api.collectionName.set('  orders  ');

    await c.api.submit();

    expect(calls[0]).toMatchObject({ dbName: 'shop', collectionName: 'orders' });
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('rejects a blank database name without calling the server', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.dbName.set('   ');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please enter a database name');
    c.dispose();
  });

  it('rejects an invalid database name — dots included, unlike collections', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.dbName.set('shop.v2');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith(
      'Database name can only contain letters, numbers, underscores, and hyphens'
    );
    c.dispose();
  });

  it('rejects an invalid initial collection but allows dots in it', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.dbName.set('shop');
    c.api.collectionName.set('bad name!');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith(
      'Collection name can only contain letters, numbers, underscores, hyphens, and dots'
    );

    c.api.collectionName.set('orders.v2');
    await c.api.submit();
    expect(calls).toEqual([{ connectionId: 'c1', dbName: 'shop', collectionName: 'orders.v2' }]);
    c.dispose();
  });

  it('on failure: prefixed toast, no cache refresh, modal stays open, submitting resets', async () => {
    const { deps, toast, modals } = makeDeps(async () => {
      throw new Error('not authorized');
    });
    const c = make(deps);
    c.api.dbName.set('shop');

    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('Failed to create database', {
      detail: 'not authorized'
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidateTree).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });

  it('submitting spans the whole submit, including the cache refresh', async () => {
    // The mutation's own `isPending` would drop to false in between and let the button re-enable
    // for a frame, so a dedicated signal spans the whole submit.
    let releaseRefresh: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      releaseRefresh = r;
    });
    const { deps } = makeDeps();
    invalidateTree.mockImplementation(async () => {
      await gate;
    });

    const c = make(deps);
    c.api.dbName.set('shop');
    const inFlight = c.api.submit();
    expect(c.api.submitting.value).toBe(true);

    releaseRefresh?.();
    await inFlight;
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
 * default. The SCOPE of the question matters: a new database is never in `protectedDatabases`,
 * so the question is asked about the initial collection this writes. `isProtectedTarget` answers
 * a whole-database question with "yes" whenever any collection filter exists, a fail-safe for a
 * drop, which destroys every collection in the database. Nothing is destroyed here, so that
 * branch would warn about a database nobody protected.
 */
describe('createDatabaseModalController — a write-protected connection', () => {
  it('asks first, naming the connection, and carries the flag when confirmed', async () => {
    const { deps, calls, confirmAsk } = makeDeps(undefined, {
      connections: [{ id: 'c1', name: 'Prod-EU', writeProtection: { enabled: true } }],
      confirm: true
    });
    const c = make(deps);
    await flush();
    c.api.dbName.set('analytics');

    await c.api.submit();

    expect(confirmAsk).toHaveBeenCalledOnce();
    const asked = confirmAsk.mock.calls[0]?.[0] as {
      message: string;
      variant?: string;
      protection?: { connectionName: string; dbName: string; collectionName?: string };
    };
    // The scope is STRUCTURED, not a sentence. See `ConfirmProtection`.
    expect(asked.protection).toMatchObject({ connectionName: 'Prod-EU' });
    // The initial collection is named, because it is the thing that gets written.
    expect(asked.message).toContain('_init');
    expect(asked.variant).toBe('danger');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.['bypassWriteProtection']).toBe(true);
    c.dispose();
  });

  it('creates nothing when the dialog is declined', async () => {
    const { deps, calls, modals } = makeDeps(undefined, {
      connections: [{ id: 'c1', name: 'Prod-EU', writeProtection: { enabled: true } }],
      confirm: false
    });
    const c = make(deps);
    await flush();
    c.api.dbName.set('analytics');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });

  /**
   * The branch the collection-scoped question exists to avoid. A connection protecting two
   * collections by name protects neither a brand-new database nor the `_init` inside it, so
   * creating one asks nothing. Asked database-wide, this would have raised a danger dialog.
   */
  it('says nothing when only unrelated collections are protected', async () => {
    const { deps, calls, confirmAsk } = makeDeps(undefined, {
      connections: [
        {
          id: 'c1',
          name: 'Prod-EU',
          writeProtection: { enabled: true, protectedCollections: ['orders', 'users'] }
        }
      ]
    });
    const c = make(deps);
    await flush();
    c.api.dbName.set('analytics');

    await c.api.submit();

    expect(confirmAsk).not.toHaveBeenCalled();
    // `undefined`, never `false`. The fake `mutate` sees the key because this is a direct call;
    // JSON drops an `undefined` value, so nothing reaches the sidecar.
    expect(calls[0]?.['bypassWriteProtection']).toBeUndefined();
    c.dispose();
  });
});

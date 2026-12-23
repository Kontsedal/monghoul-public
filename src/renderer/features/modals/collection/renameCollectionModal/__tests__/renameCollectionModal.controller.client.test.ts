import { createTestController } from '@kontsedal/olas-core/testing';
import {
  catalogDescriptionsQuery,
  catalogListQuery
} from '@renderer/data/queries/catalog/providerCatalog';
import { renameCollectionModalController } from '@renderer/features/modals/collection/renameCollectionModal/renameCollectionModal.controller';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

function makeDeps(rename?: (input: unknown) => Promise<unknown>) {
  const calls: unknown[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const deps = {
    trpc: {
      connectionTree: {
        renameCollection: {
          mutate: async (input: unknown) => {
            calls.push(input);
            return rename ? await rename(input) : undefined;
          }
        }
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

const props = {
  connectionId: 'c1',
  connectionName: 'Local',
  dbName: 'shop',
  currentCollectionName: 'orders',
  modalId: 'm1'
};

const make = (deps: Record<string, unknown>) =>
  createTestController(renameCollectionModalController, { deps: deps as never, props });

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

describe('renameCollectionModalController', () => {
  it('seeds from the current name, which is therefore not yet submittable', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.newCollectionName.value).toBe('orders');
    expect(c.api.canRename.value).toBe(false);
    c.dispose();
  });

  it('gates the button on the character rule as well as on difference', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.newCollectionName.set('orders!');
    expect(c.api.canRename.value).toBe(false);
    c.api.newCollectionName.set('orders.v2');
    expect(c.api.canRename.value).toBe(true);
    c.dispose();
  });

  it('judges the trimmed name, which is the one it sends', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.newCollectionName.set(' orders ');
    expect(c.api.canRename.value).toBe(false);
    c.dispose();
  });

  it('renames, refreshes the connection tree, toasts, and closes', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = make(deps);
    c.api.newCollectionName.set('orders_v2');

    await c.api.submit();

    expect(calls).toEqual([
      {
        connectionId: 'c1',
        dbName: 'shop',
        oldCollectionName: 'orders',
        newCollectionName: 'orders_v2'
      }
    ]);
    expect(invalidateTree).toHaveBeenCalledTimes(1);
    expect(invalidateTree).toHaveBeenCalledWith('c1', 'shop');
    expect(invalidateDetails).toHaveBeenCalledWith('c1', 'shop');
    expect(toast.success).toHaveBeenCalledWith('Collection renamed from "orders" to "orders_v2"');
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });

  it('rejects an unchanged or empty name without calling the server', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);

    await c.api.submit();
    c.api.newCollectionName.set('');
    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledWith('Please enter a different collection name');
    c.dispose();
  });

  it('rejects invalid characters', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.newCollectionName.set('orders v2');

    await c.api.submit();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith(
      'Collection name can only contain letters, numbers, underscores, dots, and hyphens'
    );
    c.dispose();
  });

  it('trims a padded name rather than failing it', async () => {
    // `canRename` tests the TRIMMED value against the character rule, so `submit` must test the
    // trimmed value too: " orders_v2" is a valid name once the space is gone.
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.newCollectionName.set(' orders_v2');

    expect(c.api.canRename.value).toBe(true);
    await c.api.submit();

    expect(calls[0]).toMatchObject({ newCollectionName: 'orders_v2' });
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('on failure: prefixed toast, no cache refresh, modal stays open, submitting resets', async () => {
    const { deps, toast, modals } = makeDeps(async () => {
      throw new Error('target namespace exists');
    });
    const c = make(deps);
    c.api.newCollectionName.set('orders_v2');

    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('Failed to rename collection', {
      detail: 'target namespace exists'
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

describe('the SQL branch', () => {
  const locator = {
    version: 1,
    providerId: 'postgresql',
    kind: 'schema',
    database: 'shop',
    schema: 'sales'
  } as const;

  function sqlHarness(
    status: 'success' | 'error' = 'success',
    on: { locator: unknown; current: string } = { locator, current: 'sales' }
  ) {
    const { deps, calls, toast, modals } = makeDeps();
    const prepare = vi.fn(async (_input: unknown) => ({
      token: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
      expiresAt: 0,
      text: 'ALTER SCHEMA "sales" RENAME TO "sales 2"',
      command: 'ALTER SCHEMA',
      statementClass: 'ddl',
      reasons: [],
      reasonLabels: [],
      writeProtected: false,
      connectionName: 'Local',
      database: 'shop',
      schema: null
    }));
    const execute = vi.fn(async (_input: unknown) => ({
      operationId: 'op',
      status,
      ...(status === 'error' ? { message: 'schema "sales 2" already exists' } : {})
    }));
    deps['trpc'] = {
      ...(deps['trpc'] as object),
      providerActions: { prepare: { mutate: prepare }, execute: { mutate: execute } }
    };
    deps['confirm'] = { ask: vi.fn(async () => true) };
    const ctrl = createTestController(renameCollectionModalController, {
      deps: deps as never,
      props: { ...props, currentCollectionName: on.current, sql: { locator: on.locator as never } }
    });
    return { ctrl, calls, toast, modals, prepare, execute };
  }

  it('takes any quoted name, names the kind, and says why a name cannot be used', () => {
    const { ctrl } = sqlHarness();
    expect(ctrl.api.noun).toBe('Schema');
    expect(ctrl.api.sqlKind).toBe('schema');
    expect(ctrl.api.canRename.value).toBe(false);
    expect(ctrl.api.problem.value).toBe('The new name is the current name.');
    // MongoDB's character rule does not hold: the name is quoted.
    ctrl.api.newCollectionName.set('sales 2 "q3".x');
    expect(ctrl.api.canRename.value).toBe(true);
    ctrl.api.newCollectionName.set('pg_sales');
    expect(ctrl.api.problem.value).toContain('pg_');
    expect(ctrl.api.canRename.value).toBe(false);
  });

  it('renames through the tree action and closes, with no MongoDB call', async () => {
    const { ctrl, calls, modals, execute } = sqlHarness();
    ctrl.api.newCollectionName.set('sales 2');
    await ctrl.api.submit();
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'rename', newName: 'sales 2', locator })
    );
    expect(calls).toEqual([]);
    expect(invalidateTree).not.toHaveBeenCalled();
    expect(modals.close).toHaveBeenCalledWith('m1');
  });

  it("a ClickHouse object: ClickHouse's rule, the engine for the note, the locator sent", async () => {
    const view = {
      version: 1,
      providerId: 'clickhouse',
      kind: 'view',
      database: 'events',
      name: 'daily'
    } as const;
    const { ctrl, execute, modals } = sqlHarness('success', { locator: view, current: 'daily' });
    expect(ctrl.api.noun).toBe('View');
    expect(ctrl.api.sqlProvider).toBe('clickhouse');
    expect(ctrl.api.problem.value).toBe('The new name is the current name.');
    // No 63-byte cut and no pg_ rule: the server checks the length.
    ctrl.api.newCollectionName.set(`pg_${'x'.repeat(100)}`);
    expect(ctrl.api.problem.value).toBeNull();
    ctrl.api.newCollectionName.set(' daily2');
    expect(ctrl.api.problem.value).toBe('A name cannot start or end with a space.');
    ctrl.api.newCollectionName.set('daily.v2');
    await ctrl.api.submit();
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'rename', newName: 'daily.v2', locator: view })
    );
    expect(modals.close).toHaveBeenCalledWith('m1');
  });

  it("stays open with the name after the server's refusal", async () => {
    const { ctrl, modals, toast } = sqlHarness('error');
    ctrl.api.newCollectionName.set('sales 2');
    await ctrl.api.submit();
    expect(modals.close).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Could not rename sales',
      expect.objectContaining({ detail: 'schema "sales 2" already exists' })
    );
    expect(ctrl.api.newCollectionName.value).toBe('sales 2');
    expect(ctrl.api.submitting.value).toBe(false);
  });
});

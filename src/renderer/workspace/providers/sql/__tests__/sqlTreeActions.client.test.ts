import { runSqlTreeAction } from '@renderer/workspace/providers/sql/sqlTreeActions';
import { describe, expect, it, vi } from 'vitest';

/**
 * A SQL tree row's Drop and Clear All Rows: the sidecar's review first, MongoDB's confirm with the
 * statement, the run only after a yes, and a prepare refusal as a toast with no confirm.
 */

const LOCATOR = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'sales',
  name: 'orders'
} as const;

const REVIEW = {
  token: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
  expiresAt: 0,
  text: 'DROP TABLE IF EXISTS "sales"."orders"',
  command: 'DROP TABLE',
  statementClass: 'ddl' as const,
  reasons: ['drop'],
  reasonLabels: ['DROP'],
  writeProtected: false,
  connectionName: 'Prod',
  database: 'shop',
  schema: 'sales'
};

function deps(over: { prepare?: () => Promise<unknown>; confirm?: boolean; status?: string } = {}) {
  const prepare = vi.fn(over.prepare ?? (async () => REVIEW));
  const execute = vi.fn(async (_input: unknown) => ({
    operationId: 'op',
    status: over.status ?? 'success',
    ...(over.status === 'error'
      ? { message: 'cannot drop table orders because other objects depend on it' }
      : {})
  }));
  const ask = vi.fn(async (_options: unknown) => over.confirm ?? true);
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  return {
    deps: {
      trpc: { providerActions: { prepare: { mutate: prepare }, execute: { mutate: execute } } },
      confirm: { ask },
      toast
    } as never,
    prepare,
    execute,
    ask,
    toast
  };
}

describe('runSqlTreeAction', () => {
  it('asks with the statement shown, then runs with the review token', async () => {
    const harness = deps();
    const ran = await runSqlTreeAction(harness.deps, {
      connectionId: 'pg1',
      action: 'drop',
      locator: LOCATOR
    });
    expect(ran).toBe(true);
    expect(harness.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Delete Table',
        confirmLabel: 'Delete',
        variant: 'danger',
        protection: expect.objectContaining({
          kind: 'destructive',
          statement: 'DROP TABLE IF EXISTS "sales"."orders"',
          operations: ['DROP']
        })
      })
    );
    expect(harness.execute).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'drop', writeReviewToken: REVIEW.token, locator: LOCATOR })
    );
    expect(harness.toast.success).toHaveBeenCalledWith('Dropped sales.orders');
  });

  it('runs nothing after a no', async () => {
    const harness = deps({ confirm: false });
    expect(
      await runSqlTreeAction(harness.deps, {
        connectionId: 'pg1',
        action: 'truncate',
        locator: LOCATOR
      })
    ).toBe(false);
    expect(harness.execute).not.toHaveBeenCalled();
  });

  it("a prepare refusal is a toast with the server's text and no confirm", async () => {
    const harness = deps({
      prepare: async () => {
        throw new Error(
          'This connection is read-only. Change its access mode to drop or clear an object.'
        );
      }
    });
    expect(
      await runSqlTreeAction(harness.deps, {
        connectionId: 'pg1',
        action: 'drop',
        locator: LOCATOR
      })
    ).toBe(false);
    expect(harness.ask).not.toHaveBeenCalled();
    expect(harness.toast.error).toHaveBeenCalledWith('Could not prepare the change', {
      detail: 'This connection is read-only. Change its access mode to drop or clear an object.'
    });
  });

  it("a write that failed on the server says the server's text", async () => {
    const harness = deps({ status: 'error' });
    await runSqlTreeAction(harness.deps, { connectionId: 'pg1', action: 'drop', locator: LOCATOR });
    expect(harness.toast.error).toHaveBeenCalledWith('Could not drop sales.orders', {
      detail: 'cannot drop table orders because other objects depend on it'
    });
  });
});

describe('runSqlTreeAction: Rename', () => {
  const RENAME = {
    ...REVIEW,
    text: 'ALTER TABLE "sales"."orders" RENAME TO "orders_old"',
    command: 'ALTER TABLE',
    reasons: [],
    reasonLabels: []
  };
  const request = {
    connectionId: 'pg1',
    action: 'rename' as const,
    locator: LOCATOR,
    newName: 'orders_old'
  };

  it('asks nothing on an unprotected connection and runs with the token and the new name', async () => {
    const harness = deps({ prepare: async () => RENAME });
    expect(await runSqlTreeAction(harness.deps, request)).toBe(true);
    expect(harness.prepare).toHaveBeenCalledWith(request);
    expect(harness.ask).not.toHaveBeenCalled();
    expect(harness.execute).toHaveBeenCalledWith(
      expect.objectContaining({ newName: 'orders_old', writeReviewToken: REVIEW.token })
    );
    expect(harness.toast.success).toHaveBeenCalledWith('Renamed sales.orders to orders_old');
  });

  it('asks Rename Anyway on a write-protected connection, and runs nothing after a no', async () => {
    const harness = deps({
      prepare: async () => ({ ...RENAME, writeProtected: true }),
      confirm: false
    });
    expect(await runSqlTreeAction(harness.deps, request)).toBe(false);
    expect(harness.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Rename Table',
        confirmLabel: 'Rename Anyway',
        protection: expect.objectContaining({
          kind: 'protected',
          statement: 'ALTER TABLE "sales"."orders" RENAME TO "orders_old"',
          operations: ['ALTER TABLE']
        })
      })
    );
    expect(harness.execute).not.toHaveBeenCalled();
  });

  it("shows the server's text when the rename fails, and a prepare refusal as a toast", async () => {
    const failed = deps({ prepare: async () => RENAME, status: 'error' });
    expect(await runSqlTreeAction(failed.deps, request)).toBe(false);
    expect(failed.toast.error).toHaveBeenCalledWith(
      'Could not rename sales.orders',
      expect.objectContaining({ detail: expect.any(String) })
    );
    const refused = deps({
      prepare: async () => {
        throw new Error('This connection is read-only.');
      }
    });
    expect(await runSqlTreeAction(refused.deps, request)).toBe(false);
    expect(refused.ask).not.toHaveBeenCalled();
    expect(refused.execute).not.toHaveBeenCalled();
    expect(refused.toast.error).toHaveBeenCalledWith('Could not prepare the change', {
      detail: 'This connection is read-only.'
    });
  });
});

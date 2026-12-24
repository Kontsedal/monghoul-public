import {
  cancelSqlDesignAction,
  designVerb,
  openSqlDesignDraft,
  runSqlDesignAction
} from '@renderer/workspace/providers/sql/sqlDesignActions';
import type { TableDesign } from '@shared/providers/sql/tableDesign/tableDesign.types';
import { describe, expect, it, vi } from 'vitest';

/**
 * The table dialogs' writes from the renderer: the review first, a confirm only for reasons or
 * write protection, the run with the review's token and the caller's operation ID, one new review
 * when the token expired, and Open as Draft with the builder's text.
 */

const DESIGN: TableDesign = {
  action: 'create-index',
  target: { providerId: 'postgresql', database: 'shop', schema: 'sales', table: 'orders' },
  name: '',
  keys: [{ kind: 'column', value: 'status', direction: 'asc', nulls: null }],
  unique: false,
  where: '',
  method: 'btree',
  include: [],
  concurrently: true
};

const REVIEW = {
  token: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
  expiresAt: 0,
  text: 'CREATE INDEX CONCURRENTLY ON "sales"."orders" ("status")',
  command: 'CREATE INDEX',
  statementClass: 'ddl' as const,
  reasons: [] as string[],
  reasonLabels: [] as string[],
  writeProtected: false,
  connectionName: 'Prod',
  database: 'shop',
  schema: 'sales'
};

function harness(
  over: {
    review?: Partial<typeof REVIEW>;
    prepare?: () => Promise<unknown>;
    execute?: () => Promise<unknown>;
    confirm?: boolean;
  } = {}
) {
  const prepare = vi.fn(over.prepare ?? (async () => ({ ...REVIEW, ...over.review })));
  const execute = vi.fn(over.execute ?? (async () => ({ operationId: 'op-1', status: 'success' })));
  const ask = vi.fn(async (_options: unknown) => over.confirm ?? true);
  const stopDesign = vi.fn(async () => ({}));
  const create = vi.fn(async (_input: unknown) => ({ id: 'tab-1' }));
  const requestFocus = vi.fn();
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  return {
    deps: {
      trpc: {
        providerActions: {
          prepareDesign: { mutate: prepare },
          executeDesign: { mutate: execute },
          stopDesign: { mutate: stopDesign }
        },
        providerTabs: { create: { mutate: create } }
      },
      confirm: { ask },
      toast,
      editorBuffer: { requestFocus }
    } as never,
    prepare,
    execute,
    ask,
    stopDesign,
    create,
    requestFocus,
    toast
  };
}

describe('runSqlDesignAction', () => {
  it('runs a plain create with no question, with the caller’s operation ID', async () => {
    const h = harness();
    const outcome = await runSqlDesignAction(h.deps, 'pg1', DESIGN, 'op-mine');
    expect(outcome).toEqual({ status: 'success', operationId: 'op-1', notices: [] });
    expect(h.ask).not.toHaveBeenCalled();
    expect(h.execute).toHaveBeenCalledWith({
      connectionId: 'pg1',
      design: DESIGN,
      operationId: 'op-mine',
      writeReviewToken: REVIEW.token
    });
  });

  it('asks on a write-protected connection with the protected words', async () => {
    const h = harness({ review: { writeProtected: true } });
    await runSqlDesignAction(h.deps, 'pg1', DESIGN);
    expect(h.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Write-Protected Connection',
        protection: expect.objectContaining({ kind: 'protected', statement: REVIEW.text })
      })
    );
  });

  it('asks for review reasons with the design’s verb, and a No runs nothing', async () => {
    const h = harness({
      review: { reasons: ['mutation'], reasonLabels: ['a mutation'] },
      confirm: false
    });
    const build: TableDesign = {
      action: 'materialize-index',
      target: { providerId: 'clickhouse', database: 'shop', table: 'events' },
      name: 'kind_idx'
    };
    expect(await runSqlDesignAction(h.deps, 'ch1', build)).toEqual({ status: 'declined' });
    expect(h.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Build Index',
        confirmLabel: 'Build Index',
        variant: 'danger'
      })
    );
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('answers a prepare refusal with its text and no question', async () => {
    const h = harness({
      prepare: async () => {
        throw new Error(
          'This connection is read-only. Change its access mode to create or change a table.'
        );
      }
    });
    expect(await runSqlDesignAction(h.deps, 'pg1', DESIGN)).toEqual({
      status: 'refused',
      message: 'This connection is read-only. Change its access mode to create or change a table.'
    });
    expect(h.ask).not.toHaveBeenCalled();
  });

  it('reviews once more when the token expired, and runs the same text with no second question', async () => {
    let calls = 0;
    const h = harness({
      review: { writeProtected: true },
      execute: async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error(
            'The confirmation of this change is no longer valid. Choose the action again to confirm it.'
          );
        }
        return { operationId: 'op-2', status: 'success' };
      }
    });
    expect((await runSqlDesignAction(h.deps, 'pg1', DESIGN)).status).toBe('success');
    expect(h.prepare).toHaveBeenCalledTimes(2);
    expect(h.ask).toHaveBeenCalledTimes(1);
  });

  it('asks again when the second review asks more than the first', async () => {
    let reviews = 0;
    let calls = 0;
    const h = harness({
      prepare: async () => {
        reviews += 1;
        return { ...REVIEW, writeProtected: reviews > 1 };
      },
      execute: async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error(
            'The confirmation of this change is no longer valid. Choose the action again to confirm it.'
          );
        }
        return { operationId: 'op-2', status: 'success' };
      }
    });
    expect((await runSqlDesignAction(h.deps, 'pg1', DESIGN)).status).toBe('success');
    expect(h.ask).toHaveBeenCalledTimes(1);
    expect(h.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Write-Protected Connection' })
    );
  });

  it('sends nothing when Stop came before the statement, and tells the caller when it goes', async () => {
    const h = harness();
    const stopped = await runSqlDesignAction(h.deps, 'pg1', DESIGN, 'op-x', {
      stopped: () => true
    });
    expect(stopped.status).toBe('cancelled');
    expect(h.execute).not.toHaveBeenCalled();
    const onExecute = vi.fn();
    await runSqlDesignAction(h.deps, 'pg1', DESIGN, 'op-y', { onExecute });
    expect(onExecute).toHaveBeenCalledTimes(1);
  });

  it('answers a failed run with the server’s text and its notices', async () => {
    const h = harness({
      execute: async () => ({
        operationId: 'op-3',
        status: 'unknown',
        message: 'canceling statement due to user request',
        notices: ['The index "orders_status_idx" is INVALID.']
      })
    });
    expect(await runSqlDesignAction(h.deps, 'pg1', DESIGN)).toEqual({
      status: 'unknown',
      operationId: 'op-3',
      message: 'canceling statement due to user request',
      notices: ['The index "orders_status_idx" is INVALID.']
    });
  });

  it('asks again when the Stop reached the sidecar before the run’s request, and stops once it has', async () => {
    const answers = [{ stopped: false }, { stopped: false }, { stopped: true }];
    const mutate = vi.fn(async () => answers.shift() ?? { stopped: true });
    const wait = vi.fn(async () => undefined);
    await cancelSqlDesignAction(
      { trpc: { providerActions: { stopDesign: { mutate } } } } as never,
      'op-early',
      wait
    );
    expect(mutate).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it('asks once when the sidecar keeps the Stop of a run it still plans', async () => {
    const mutate = vi.fn(async () => ({ stopped: true }));
    const wait = vi.fn(async () => undefined);
    await cancelSqlDesignAction(
      { trpc: { providerActions: { stopDesign: { mutate } } } } as never,
      'op-planning',
      wait
    );
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate).toHaveBeenCalledWith({ operationId: 'op-planning' });
    expect(wait).not.toHaveBeenCalled();
  });

  it('stops a run by its operation ID through the design route', async () => {
    const h = harness();
    await cancelSqlDesignAction(h.deps, 'op-mine');
    expect(h.stopDesign).toHaveBeenCalledWith({ operationId: 'op-mine' });
  });
});

describe('openSqlDesignDraft', () => {
  it('opens the builder’s text, unformatted, in the design’s database and schema', async () => {
    const h = harness();
    expect(await openSqlDesignDraft(h.deps, 'pg1', DESIGN)).toBe('tab-1');
    expect(h.create).toHaveBeenCalledWith({
      connectionId: 'pg1',
      title: 'Create Index',
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: 'sales',
        text: 'CREATE INDEX CONCURRENTLY ON "sales"."orders" ("status")',
        parameters: []
      }
    });
    expect(h.requestFocus).toHaveBeenCalledWith('tab-1');
  });

  it('opens nothing for a design with problems', async () => {
    const h = harness();
    expect(await openSqlDesignDraft(h.deps, 'pg1', { ...DESIGN, keys: [] })).toBeNull();
    expect(h.create).not.toHaveBeenCalled();
  });

  it('names each action', () => {
    expect(designVerb({ action: 'vacuum', target: DESIGN.target, analyze: true })).toBe(
      'Vacuum and Analyze'
    );
    expect(
      designVerb({
        action: 'optimize',
        target: { providerId: 'clickhouse', database: 'd', table: 't' }
      })
    ).toBe('Optimize Table');
  });
});

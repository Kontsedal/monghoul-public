import { createTestController } from '@kontsedal/olas-core/testing';
import { createTableModalController } from '@renderer/features/modals/sql/createTableModal/createTableModal.controller';
import { describe, expect, it, vi } from 'vitest';

/**
 * Create Table's controller: Create is on with only empty required fields and a click marks them,
 * any other problem holds it, a Stop before the statement goes out keeps it back, and ClickHouse's
 * Order by follows the first column.
 */

const REVIEW = {
  token: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
  expiresAt: 0,
  text: '',
  command: 'CREATE TABLE',
  statementClass: 'ddl' as const,
  reasons: [] as string[],
  reasonLabels: [] as string[],
  writeProtected: false,
  connectionName: 'Analytics',
  database: 'warehouse',
  schema: 'sales'
};

function harness(
  target:
    | { providerId: 'postgresql'; database: string; schema: string }
    | { providerId: 'clickhouse'; database: string }
    | { providerId: 'sqlite' } = {
    providerId: 'postgresql',
    database: 'warehouse',
    schema: 'sales'
  }
) {
  let releasePrepare: () => void = () => undefined;
  const prepare = vi.fn(
    () =>
      new Promise((done) => {
        releasePrepare = () => done(REVIEW);
      })
  );
  // The run's answer waits for `answerExecute`, as a run the sidecar still plans does.
  let answerExecute: ((answer: unknown) => void) | null = null;
  let holdExecute = false;
  const execute = vi.fn(() =>
    holdExecute
      ? new Promise((done) => {
          answerExecute = done;
        })
      : Promise.resolve({ operationId: 'op', status: 'success' })
  );
  const stopDesign = vi.fn(async (_input: { operationId: string }) => ({ stopped: true }));
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const deps = {
    trpc: {
      providerActions: {
        prepareDesign: { mutate: prepare },
        executeDesign: { mutate: execute },
        stopDesign: { mutate: stopDesign }
      },
      providerProfiles: {
        get: { query: async () => ({ config: { accessMode: 'read-write' } }) }
      }
    },
    toast,
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    events: { revealSqlObject: { emit: vi.fn() } },
    clipboard: { writeText: vi.fn(async () => undefined) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  };
  const ctrl = createTestController(createTableModalController, {
    deps: deps as never,
    props: { connectionId: 'pg1', connectionName: 'Analytics', target, modalId: 'm1' }
  });
  return {
    api: ctrl.api,
    prepare,
    execute,
    stopDesign,
    releasePrepare: () => releasePrepare(),
    holdExecute: () => {
      holdExecute = true;
    },
    answerExecute: (answer: unknown) => answerExecute?.(answer),
    toast
  };
}

describe('the Create Table controller', () => {
  it('keeps Create on with only the empty name, and a click marks it', async () => {
    const h = harness();
    expect(h.api.canCreate.peek()).toBe(true);
    expect(h.api.dialog.problems.peek()).toEqual([]);
    expect(h.api.dialog.hint.peek()).toBe('Enter a name.');
    await h.api.submit();
    expect(h.prepare).not.toHaveBeenCalled();
    expect(h.api.dialog.problems.peek().map((p) => p.path)).toEqual(['name']);
  });

  it('holds Create while a field has a problem that is not an empty one', () => {
    const h = harness();
    h.api.name.set('orders');
    const id = h.api.editor.rows.peek()[0]!.id;
    h.api.editor.update(id, { type: 'bigint; DROP TABLE x' });
    expect(h.api.canCreate.peek()).toBe(false);
    expect(h.api.dialog.hint.peek()).toBe('Fix the marked fields to update the SQL.');
    expect(h.api.dialog.problems.peek().map((p) => p.path)).toEqual(['columns.0.type']);
  });

  it('keeps the statement back when Stop comes before it goes out', async () => {
    const h = harness();
    h.api.name.set('orders');
    const run = h.api.submit();
    await vi.waitFor(() => expect(h.prepare).toHaveBeenCalled());
    expect(h.api.dialog.executing.peek()).toBe(false);
    h.api.stop();
    h.releasePrepare();
    await run;
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.api.dialog.note.peek()?.message).toBe('The change was stopped.');
  });

  it('offers a STRICT table’s types only while Strict is ticked, and keeps a row’s text', () => {
    const h = harness({ providerId: 'sqlite' });
    const types = () => h.api.editor.typeOptions.peek().map((option) => option.type);
    expect(types()).toContain('NUMERIC');
    const id = h.api.editor.rows.peek()[0]!.id;
    h.api.editor.update(id, { type: 'DATETIME' });
    h.api.strict.set(true);
    expect(types()).toEqual(['INTEGER', 'REAL', 'TEXT', 'BLOB', 'ANY']);
    expect(h.api.editor.rows.peek()[0]?.column.type).toBe('DATETIME');
    expect(h.api.dialog.problems.peek().map((p) => p.path)).toContain('columns.0.type');
    h.api.strict.set(false);
    expect(types()).toContain('DATETIME');
  });

  it('asks the sidecar to stop a run it still plans, and shows the same stopped state', async () => {
    const h = harness();
    h.holdExecute();
    h.api.name.set('orders');
    const run = h.api.submit();
    h.releasePrepare();
    await vi.waitFor(() => expect(h.execute).toHaveBeenCalled());
    expect(h.api.dialog.executing.peek()).toBe(true);
    h.api.stop();
    await vi.waitFor(() => expect(h.stopDesign).toHaveBeenCalled());
    // `stopDesign` answered true once: the sidecar keeps the Stop, so it asks no second time.
    expect(h.stopDesign.mock.calls).toEqual([[{ operationId: expect.any(String) }]]);
    // The sidecar's answer to a Stop in its planning gap.
    h.answerExecute({ operationId: 'op', status: 'cancelled' });
    await run;
    expect(h.api.dialog.note.peek()).toEqual({
      tone: 'warning',
      message: 'The change was stopped.',
      notices: []
    });
    expect(h.api.dialog.pending.peek()).toBe(false);
    expect(h.api.dialog.executing.peek()).toBe(false);
  });

  it('follows the first column in Order by until it is edited, quoted when it needs it', () => {
    const h = harness({ providerId: 'clickhouse', database: 'events' });
    expect(h.api.clickhouse.peek().orderBy).toBe('id');
    const id = h.api.editor.rows.peek()[0]!.id;
    h.api.editor.update(id, { name: 'order-id' });
    expect(h.api.clickhouse.peek().orderBy).toBe('`order-id`');
    h.api.editor.update(id, { name: 'null' });
    expect(h.api.clickhouse.peek().orderBy).toBe('`null`');
    h.api.editor.update(id, { name: 'id', nullable: true });
    expect(h.api.clickhouse.peek().orderBy).toBe('');
    h.api.setClickhouse({ orderBy: '(id, at)' });
    h.api.editor.update(id, { name: 'event_id', nullable: false });
    expect(h.api.clickhouse.peek().orderBy).toBe('(id, at)');
  });
});

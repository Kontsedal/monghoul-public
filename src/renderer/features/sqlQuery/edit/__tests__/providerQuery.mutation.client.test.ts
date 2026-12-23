import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  BUSY_DRAFT_TEXT,
  createProviderMutation,
  PREVIOUS_RESULT_TEXT,
  RELOAD_NOTHING_TEXT,
  RELOAD_UNKNOWN_TEXT,
  STALE_DRAFT_TEXT,
  UPDATE_DEFAULT_TEXT
} from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import { createAppEvents } from '@renderer/platform/events';
import { createPendingEdits } from '@renderer/workspace/providers/pendingEdits';
import type { PgResultEdit } from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

/**
 * The grid draft of a SQL draft: it reads the shown read's edit facts, stages changes in memory
 * only, counts them, and keeps them as stale after a rerun, a new profile revision, a write in its
 * database, or another window's apply.
 */

function resultOf(
  operationId: string,
  statementClass: 'read' | 'dml' = 'read',
  rows: (string | null)[][] = [
    ['1', 'a'],
    ['2', null]
  ]
): SqlResult {
  const column = (id: string, ordinal: number, name: string) => ({
    id,
    ordinal,
    name,
    typeOid: 25,
    typeName: 'text',
    format: 'postgres-text' as const,
    category: 'text' as const
  });
  return {
    version: 1,
    providerId: 'postgresql',
    operationId,
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass,
    payload: {
      kind: 'tabular',
      columns: [column('c0', 0, 'id'), column('c1', 1, 'note')],
      rows,
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  } as SqlResult;
}

const editOf = (snapshotId: string): PgResultEdit => ({
  editable: true,
  snapshotId,
  relation: { schema: 'sales', name: 'orders' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null }
  ],
  rowTokens: [`${snapshotId}-r0`, `${snapshotId}-r1`],
  insert: { fields: [], refusal: 'no-insert-privilege' },
  canDelete: true
});

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

function setup(answers: Record<string, PgResultEdit> = { 'op-1': editOf('s1') }) {
  const events = createAppEvents();
  const result = signal<SqlResult | null>(resultOf('op-1'));
  const revision = signal<number | undefined>(3);
  const editState = vi.fn(async ({ operationId }: { operationId: string }) => {
    const answer = answers[operationId];
    if (!answer) return { editable: false, refusal: 'expired' } as PgResultEdit;
    return answer;
  });
  const writeText = vi.fn(async (_text: string) => {});
  const toast = { info: vi.fn(), error: vi.fn(), success: vi.fn() };
  const host = defineController((ctx) =>
    createProviderMutation(ctx, {
      tabId: 't1',
      connectionId: signal<string | undefined>('pg1'),
      database: signal<string | undefined>('shop'),
      revision,
      result
    })
  );
  const trpc = { providerMutations: { editState: { query: editState } } };
  const c = createTestController(host, {
    deps: { trpc, events, toast, clipboard: { writeText } } as never,
    props: undefined as never
  });
  return {
    ...c.api,
    result,
    revision,
    events,
    editState,
    writeText,
    toast,
    trpc,
    dispose: c.dispose
  };
}

/** A ClickHouse read of `events.accounts` and its facts. */
function clickhouseOf(operationId: string, rows = 60): SqlResult {
  const base = resultOf(
    operationId,
    'read',
    Array.from({ length: rows }, (_, i) => [String(i), `it's ${i}`])
  );
  return { ...base, providerId: 'clickhouse' } as SqlResult;
}

const clickhouseEdit = (snapshotId: string, rows = 60): PgResultEdit => ({
  editable: true,
  snapshotId,
  relation: { schema: 'events', name: 'accounts' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'UInt64', refusal: 'key' },
    { columnId: 'c1', name: 'name', attnum: 2, type: 'String', refusal: null, hasDefault: true }
  ],
  rowTokens: Array.from({ length: rows }, (_, i) => `${snapshotId}-r${i}`),
  rowRefusals: { [`${snapshotId}-r1`]: 'duplicate-key', [`${snapshotId}-r2`]: 'ambiguous-key' },
  insert: { fields: [], refusal: 'no-insert-privilege' },
  canDelete: true
});

describe('the grid draft of a ClickHouse result', () => {
  async function clickhouse() {
    const m = setup({ 'op-ch': clickhouseEdit('k1') });
    m.result.set(clickhouseOf('op-ch'));
    await flush();
    return m;
  }

  it('asks for the edit facts as for PostgreSQL, and stages on them', async () => {
    const m = await clickhouse();
    expect(m.editState).toHaveBeenCalledWith(
      { tabId: 't1', operationId: 'op-ch' },
      expect.anything()
    );
    expect(m.gridEdits.peek()).toMatchObject({ transaction: false, changes: 50 });
    expect(m.setCell('k1-r0', 'c1', { kind: 'value', text: 'b' })).toBeNull();
    expect(m.count.peek()).toBe(1);
    m.dispose();
  });

  it('refuses a row the server marked, with its reason, for a cell and a delete', async () => {
    const m = await clickhouse();
    expect(m.setCell('k1-r1', 'c1', { kind: 'value', text: 'b' })).toBe(
      'Another row has the same key, so this row cannot be found again.'
    );
    // The whole intent: one refused row stages no deletion.
    expect(m.deleteRows(['k1-r0', 'k1-r2'])).toBe(
      'The key of this row can be text or bytes, so the row cannot be found again exactly.'
    );
    expect(m.count.peek()).toBe(0);
    m.dispose();
  });

  it('refuses DEFAULT in an update: ClickHouse takes it only in a new row', async () => {
    const m = await clickhouse();
    expect(m.setCell('k1-r0', 'c1', { kind: 'default' })).toBe(UPDATE_DEFAULT_TEXT);
    expect(m.count.peek()).toBe(0);
    m.dispose();
  });

  it('takes 50 changes, not 100; a change that removes one still works', async () => {
    const m = await clickhouse();
    const tokens = Array.from({ length: 60 }, (_, i) => `k1-r${i}`).filter(
      (t) => t !== 'k1-r1' && t !== 'k1-r2'
    );
    expect(m.deleteRows(tokens.slice(0, 50))).toBeNull();
    expect(m.count.peek()).toBe(50);
    expect(m.deleteRows([tokens[50] as string])).toBe(
      'A review takes at most 50 changes. Review and apply these first.'
    );
    expect(m.count.peek()).toBe(50);
    expect(m.undoDelete(tokens[0] as string)).toBeNull();
    expect(m.count.peek()).toBe(49);
    m.dispose();
  });

  it("Copy draft writes ClickHouse's names in backticks and its literals", async () => {
    const m = await clickhouse();
    expect(m.setCell('k1-r3', 'c1', { kind: 'value', text: "a'b" })).toBeNull();
    expect(await m.copyDraft()).toBe(true);
    const text = m.writeText.mock.calls[0]?.[0] as string;
    expect(text).toContain('Changes to `events`.`accounts`:');
    expect(text).toContain("- Update `id` = 3: `name` = 'a\\'b'");
    m.dispose();
  });
});

describe('the grid draft of a SQL draft', () => {
  it('reads the facts of the shown read, stages by token, and counts the changes', async () => {
    const m = setup();
    await flush();
    expect(m.editState).toHaveBeenCalledWith(
      { tabId: 't1', operationId: 'op-1' },
      expect.anything()
    );
    expect(m.state.peek()).toBe('idle');
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'b' })).toBeNull();
    expect(m.deleteRows(['s1-r0'])).toBeNull();
    expect(m.count.peek()).toBe(2);
    expect(m.state.peek()).toBe('editing');
    expect(m.changes()).toEqual({
      operationId: 'op-1',
      snapshotId: 's1',
      changes: [
        { kind: 'update', rowToken: 's1-r1', values: { c1: { kind: 'value', text: 'b' } } },
        { kind: 'delete', rowToken: 's1-r0' }
      ]
    });
    // The read showed NULL there: setting NULL back is no change.
    expect(m.setCell('s1-r1', 'c1', { kind: 'null' })).toBeNull();
    expect(m.count.peek()).toBe(1);
    // A key column says why it cannot change.
    expect(m.setCell('s1-r1', 'c0', { kind: 'value', text: '9' })).toBe(
      'A primary key value cannot be changed here.'
    );
    m.dispose();
  });

  it("a write's RETURNING rows and a result that is not editable stage nothing", async () => {
    const m = setup({ 'op-1': { editable: false, refusal: 'shape' } });
    await flush();
    expect(m.setCell('x', 'c1', { kind: 'null' })).toBe(
      'Only a SELECT of one table, with plain columns, can be edited.'
    );
    m.result.set(resultOf('op-w', 'dml'));
    await flush();
    expect(m.editState).not.toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op-w' }),
      expect.anything()
    );
    expect(m.facts.peek()).toBeNull();
    m.dispose();
  });

  it('a rerun keeps the changes as stale; nothing more stages; Discard clears it', async () => {
    const m = setup({ 'op-1': editOf('s1'), 'op-2': editOf('s2') });
    await flush();
    m.setCell('s1-r0', 'c1', { kind: 'value', text: 'mine' });
    m.result.set(resultOf('op-2'));
    await flush();
    expect(m.state.peek()).toBe('stale');
    expect(m.count.peek()).toBe(1);
    expect(m.changes()).toBeNull();
    expect(m.setCell('s2-r0', 'c1', { kind: 'value', text: 'x' })).toBe(STALE_DRAFT_TEXT);
    m.discard();
    expect(m.state.peek()).toBe('idle');
    // The new read's facts stage again.
    expect(m.setCell('s2-r0', 'c1', { kind: 'value', text: 'x' })).toBeNull();
    m.dispose();
  });

  it('a rerun of an empty draft is no stale state', async () => {
    const m = setup({ 'op-1': editOf('s1'), 'op-2': editOf('s2') });
    await flush();
    m.result.set(resultOf('op-2'));
    await flush();
    expect(m.state.peek()).toBe('idle');
    m.dispose();
  });

  it('after a commit the expired strip waits for the read after it; with no read, it shows', async () => {
    const answers: Record<string, PgResultEdit> = { 'op-1': editOf('s1') };
    const t = setup(answers);
    await flush();
    t.setCell('s1-r0', 'c1', { kind: 'value', text: 'x' });
    t.committed();
    // The apply ended the snapshot: the facts read again say `expired`.
    delete answers['op-1'];
    t.events.providerDataChanged.emit({ connectionId: 'pg1', database: 'shop', operationId: 'w' });
    await flush();
    expect(t.expired.peek()).toBe(false);
    // The read after the commit lands with its own facts: still no strip.
    answers['op-2'] = editOf('s2');
    t.result.set(resultOf('op-2'));
    await flush();
    expect(t.expired.peek()).toBe(false);
    t.dispose();

    // A refresh that does not run: the old read says it is expired, with Run again.
    const none: Record<string, PgResultEdit> = { 'op-1': editOf('s1') };
    const u = setup(none);
    await flush();
    u.committed();
    delete none['op-1'];
    u.events.providerDataChanged.emit({ connectionId: 'pg1', database: 'shop', operationId: 'w' });
    await flush();
    expect(u.expired.peek()).toBe(false);
    u.readSettled();
    expect(u.expired.peek()).toBe(true);
    u.dispose();
  });

  it('a new profile revision, an expired snapshot, a write in the database and another window apply each make it stale', async () => {
    const revision = setup();
    await flush();
    revision.setCell('s1-r0', 'c1', { kind: 'value', text: 'x' });
    revision.revision.set(4);
    await flush();
    expect(revision.state.peek()).toBe('stale');
    revision.dispose();

    const write = setup();
    await flush();
    write.setCell('s1-r0', 'c1', { kind: 'value', text: 'x' });
    // Another database or connection does not touch it.
    write.events.providerDataChanged.emit({
      connectionId: 'pg1',
      database: 'other',
      operationId: 'w'
    });
    write.events.providerDataChanged.emit({
      connectionId: 'pg2',
      database: 'shop',
      operationId: 'w'
    });
    expect(write.state.peek()).toBe('editing');
    write.events.providerDataChanged.emit({
      connectionId: 'pg1',
      database: 'shop',
      operationId: 'w'
    });
    expect(write.state.peek()).toBe('stale');
    write.dispose();

    // A ClickHouse write names no database: it can reach any database of the connection.
    const anywhere = setup();
    await flush();
    anywhere.setCell('s1-r0', 'c1', { kind: 'value', text: 'x' });
    anywhere.events.providerDataChanged.emit({ connectionId: 'pg2', operationId: 'w' });
    expect(anywhere.state.peek()).toBe('editing');
    anywhere.events.providerDataChanged.emit({ connectionId: 'pg1', operationId: 'w' });
    expect(anywhere.state.peek()).toBe('stale');
    anywhere.dispose();

    const other = setup();
    await flush();
    other.setCell('s1-r0', 'c1', { kind: 'value', text: 'x' });
    other.events.providerMutationComplete.emit({
      operationId: 'a',
      tabId: 't2',
      snapshotId: 's1',
      outcome: 'committed'
    });
    expect(other.state.peek()).toBe('editing');
    // A rolled-back or unsent apply changed no row: the draft stays for a new review.
    for (const outcome of ['rolled-back', 'not-dispatched'] as const) {
      other.events.providerMutationComplete.emit({
        operationId: 'a',
        tabId: 't1',
        snapshotId: 's1',
        outcome
      });
      expect(other.state.peek()).toBe('editing');
    }
    expect(other.changes()).not.toBeNull();
    other.events.providerMutationComplete.emit({
      operationId: 'a',
      tabId: 't1',
      snapshotId: 's1',
      outcome: 'committed'
    });
    expect(other.state.peek()).toBe('stale');
    other.dispose();
  });

  it('a new profile revision reads the facts again, so an empty draft stages nothing on ended tokens', async () => {
    const m = setup();
    await flush();
    expect(m.editState).toHaveBeenCalledTimes(1);
    m.revision.set(4);
    await flush();
    expect(m.editState).toHaveBeenCalledTimes(2);
  });

  it('Copy draft names rows by their keys also when stale, and nothing goes to the server', async () => {
    const m = setup({ 'op-1': editOf('s1'), 'op-2': editOf('s2') });
    await flush();
    m.setCell('s1-r1', 'c1', { kind: 'value', text: 'n' });
    m.deleteRows(['s1-r0']);
    m.result.set(resultOf('op-2'));
    await flush();
    expect(await m.copyDraft()).toBe(true);
    const text = m.writeText.mock.calls[0]?.[0] as string;
    expect(text).toBe(
      ['Changes to sales.orders:', "- Update id = 2: note = 'n'", '- Delete id = 1'].join('\n')
    );
    expect(text).not.toContain('s1-r');
    // The draft lives in memory only: the client called no route but the facts read.
    expect(Object.keys(m.trpc.providerMutations)).toEqual(['editState']);
    m.discard();
    expect(await m.copyDraft()).toBe(false);
    m.dispose();
  });
});

describe('the lifecycle of a grid draft', () => {
  function lifecycle() {
    const pendingEdits = createPendingEdits();
    const previous = signal(false);
    const setPending = vi.fn(async (_input: { tabId: string; count: number }) => {});
    const host = defineController((ctx) =>
      createProviderMutation(ctx, {
        tabId: 't1',
        connectionId: signal<string | undefined>('pg1'),
        database: signal<string | undefined>('shop'),
        revision: signal<number | undefined>(3),
        result: signal<SqlResult | null>(resultOf('op-1')),
        previous
      })
    );
    const c = createTestController(host, {
      deps: {
        trpc: {
          providerMutations: {
            editState: { query: async () => editOf('s1') },
            setPending: { mutate: setPending }
          }
        },
        events: createAppEvents(),
        clipboard: { writeText: async () => {} },
        commands: { pendingEdits: () => pendingEdits }
      } as never,
      props: undefined as never
    });
    return { ...c.api, pendingEdits, previous, setPending, dispose: c.dispose };
  }

  it('registers with the window: the count, the discard, and gone when the tab ends', async () => {
    const m = lifecycle();
    await flush();
    expect(m.pendingEdits.has('t1')).toBe(false);
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'new' })).toBeNull();
    expect(m.pendingEdits.has('t1')).toBe(true);
    const ask = vi.fn(async () => true);
    expect(
      await m.pendingEdits.guard('t1', { confirm: ask, toastError: vi.fn() }, 'Closing the tab')
    ).toBe(true);
    expect(m.count.peek()).toBe(0);
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'again' })).toBeNull();
    m.dispose();
    expect(m.pendingEdits.has('t1')).toBe(false);
  });

  it('a previous result stages nothing new and keeps the changes it has', async () => {
    const m = lifecycle();
    await flush();
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'new' })).toBeNull();
    m.previous.set(true);
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'more' })).toBe(PREVIOUS_RESULT_TEXT);
    expect(m.count.peek()).toBe(1);
  });

  it('the draft reports its pending count to the sidecar, and 0 when its tab ends', async () => {
    const m = lifecycle();
    await flush();
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'new' })).toBeNull();
    await flush();
    expect(m.setPending).toHaveBeenLastCalledWith({ tabId: 't1', count: 1 });
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'two' })).toBeNull();
    await flush();
    expect(m.setPending).toHaveBeenLastCalledWith({ tabId: 't1', count: 2 });
    m.dispose();
    await flush();
    expect(m.setPending).toHaveBeenLastCalledWith({ tabId: 't1', count: 0 });
  });

  it('a held draft refuses the question with a toast and keeps its changes', async () => {
    const m = lifecycle();
    await flush();
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'new' })).toBeNull();
    m.setBusy(true);
    const ui = { confirm: vi.fn(async () => true), toastError: vi.fn() };
    expect(await m.pendingEdits.guard('t1', ui, 'Closing the tab')).toBe(false);
    expect(ui.confirm).not.toHaveBeenCalled();
    expect(ui.toastError).toHaveBeenCalled();
    expect(m.count.peek()).toBe(1);
    m.setBusy(false);
  });
});

describe('Reload rows', () => {
  it('moves the draft to the new read by key values, and names a change whose row is gone', async () => {
    // The new read has id 2 first, a new id 3, and no id 1.
    const m = setup({ 'op-1': editOf('s1'), 'op-2': editOf('s2') });
    await flush();
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'b' })).toBeNull();
    expect(m.deleteRows(['s1-r0'])).toBeNull();
    m.markConflict('s1-r1');
    expect(m.prepareReload()).toBeNull();
    m.result.set(
      resultOf('op-2', 'read', [
        ['2', 'x'],
        ['3', null]
      ])
    );
    await flush();
    expect(m.state.peek()).toBe('editing');
    expect(m.changes()).toEqual({
      operationId: 'op-2',
      snapshotId: 's2',
      changes: [{ kind: 'update', rowToken: 's2-r0', values: { c1: { kind: 'value', text: 'b' } } }]
    });
    expect(m.keyTextOf('s2-r0')).toBe('id = 2');
    expect(m.conflictToken.peek()).toBeNull();
    expect(m.toast.info).toHaveBeenCalledWith('1 change dropped', {
      detail: 'The new read cannot take id = 1.'
    });
    m.dispose();
  });

  it('drops a cell that the new row already holds, and keeps a stale draft live again', async () => {
    const m = setup({ 'op-1': editOf('s1'), 'op-2': editOf('s2'), 'op-3': editOf('s3') });
    await flush();
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'z' })).toBeNull();
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'y' })).toBeNull();
    // A rerun with no Reload makes the draft stale, as before.
    m.result.set(resultOf('op-2'));
    await flush();
    expect(m.state.peek()).toBe('stale');
    // Reload rows from the stale draft: another session already set id 1 to z.
    expect(m.prepareReload()).toBeNull();
    m.result.set(
      resultOf('op-3', 'read', [
        ['1', 'z'],
        ['2', null]
      ])
    );
    await flush();
    expect(m.state.peek()).toBe('editing');
    expect(m.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 's3-r1', values: { c1: { kind: 'value', text: 'y' } } }
    ]);
    expect(m.toast.info).not.toHaveBeenCalled();
    m.dispose();
  });

  it('a new read of another table makes the draft stale; an empty draft has nothing to reload', async () => {
    const other: PgResultEdit = {
      ...editOf('s2'),
      relation: { schema: 'sales', name: 'customers' }
    } as PgResultEdit;
    const m = setup({ 'op-1': editOf('s1'), 'op-2': other });
    await flush();
    expect(m.prepareReload()).toBe(RELOAD_NOTHING_TEXT);
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'b' })).toBeNull();
    expect(m.prepareReload()).toBeNull();
    m.result.set(resultOf('op-2'));
    await flush();
    expect(m.state.peek()).toBe('stale');
    expect(m.count.peek()).toBe(1);
    m.dispose();
  });

  it('a change of a column the login may not update now drops out and is named', async () => {
    const refused: PgResultEdit = {
      ...editOf('s2'),
      columns: [
        { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
        { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: 'no-update-privilege' }
      ]
    } as PgResultEdit;
    const m = setup({ 'op-1': editOf('s1'), 'op-2': refused });
    await flush();
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'b' })).toBeNull();
    expect(m.deleteRows(['s1-r0'])).toBeNull();
    expect(m.prepareReload()).toBeNull();
    m.result.set(resultOf('op-2'));
    await flush();
    expect(m.changes()?.changes).toEqual([{ kind: 'delete', rowToken: 's2-r0' }]);
    expect(m.toast.info).toHaveBeenCalledWith('1 change dropped', {
      detail: 'The new read cannot take id = 2 (note).'
    });
    m.dispose();
  });

  it('a column made again under its name is another attribute; other key names make it stale', async () => {
    const remade: PgResultEdit = {
      ...editOf('s2'),
      columns: [
        { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
        { columnId: 'c1', name: 'note', attnum: 3, type: 'text', refusal: null }
      ]
    } as PgResultEdit;
    const m = setup({ 'op-1': editOf('s1'), 'op-2': remade });
    await flush();
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'b' })).toBeNull();
    expect(m.prepareReload()).toBeNull();
    m.result.set(resultOf('op-2'));
    await flush();
    expect(m.count.peek()).toBe(0);
    expect(m.toast.info).toHaveBeenCalledWith('1 change dropped', {
      detail: 'The new read cannot take id = 2 (note).'
    });
    m.dispose();

    const renamed: PgResultEdit = {
      ...editOf('s3'),
      columns: [
        { columnId: 'c0', name: 'code', attnum: 1, type: 'integer', refusal: 'key' },
        { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null }
      ]
    } as PgResultEdit;
    const k = setup({ 'op-1': editOf('s1'), 'op-3': renamed });
    await flush();
    expect(k.setCell('s1-r1', 'c1', { kind: 'value', text: 'b' })).toBeNull();
    expect(k.prepareReload()).toBeNull();
    k.result.set(resultOf('op-3'));
    await flush();
    expect(k.state.peek()).toBe('stale');
    k.dispose();
  });

  it('a key two new rows share, and a row the new read refuses, take no change', async () => {
    const doubled: PgResultEdit = {
      ...editOf('s2'),
      rowTokens: ['s2-r0', 's2-r1', 's2-r2', 's2-r3'],
      rowRefusals: { 's2-r2': 'ambiguous-key' }
    } as PgResultEdit;
    const m = setup({ 'op-1': editOf('s1'), 'op-2': doubled });
    await flush();
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'z' })).toBeNull();
    expect(m.deleteRows(['s1-r1'])).toBeNull();
    expect(m.prepareReload()).toBeNull();
    // Another session added a second id 1; id 2 is refused; id 3 is new.
    m.result.set(
      resultOf('op-2', 'read', [
        ['1', 'a'],
        ['1', 'b'],
        ['2', null],
        ['3', 'c']
      ])
    );
    await flush();
    expect(m.count.peek()).toBe(0);
    expect(m.toast.info).toHaveBeenCalledWith('2 changes dropped', {
      detail: 'The new read cannot take id = 1, id = 2.'
    });
    m.dispose();
  });

  it('a NULL that the new row already holds drops out', async () => {
    const m = setup({ 'op-1': editOf('s1'), 'op-2': editOf('s2') });
    await flush();
    expect(m.setCell('s1-r0', 'c1', { kind: 'null' })).toBeNull();
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'k' })).toBeNull();
    expect(m.prepareReload()).toBeNull();
    m.result.set(
      resultOf('op-2', 'read', [
        ['1', null],
        ['2', null]
      ])
    );
    await flush();
    expect(m.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 's2-r1', values: { c1: { kind: 'value', text: 'k' } } }
    ]);
    m.dispose();
  });

  it('after an unknown outcome Reload rows stays off, so new rows never go in twice', async () => {
    const m = setup();
    await flush();
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'b' })).toBeNull();
    m.markStale();
    expect(m.reloadable.peek()).toBe(true);
    m.markUnknown();
    expect(m.reloadable.peek()).toBe(false);
    expect(m.prepareReload()).toBe(RELOAD_UNKNOWN_TEXT);
    // Discard ends the guard with the draft.
    m.discard();
    expect(m.reloadable.peek()).toBe(false);
    m.dispose();
  });
});

describe('the grid draft: the facts it waits for, the rows it finds, and its own takes', () => {
  /** Facts that take a new row with a `note`, under the field ID `fieldId`. */
  const insertable = (snapshotId: string, fieldId: string, attnum = 2): PgResultEdit =>
    ({
      ...editOf(snapshotId),
      insert: {
        fields: [
          {
            fieldId,
            columnId: 'c1',
            name: 'note',
            attnum,
            type: 'text',
            required: false,
            hasDefault: false
          }
        ],
        refusal: null
      }
    }) as PgResultEdit;

  it('a change while the edit facts load is refused with the reason', async () => {
    const m = setup();
    // The query has not answered yet.
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'z' })).toBe(
      'The result is still loading its edit facts.'
    );
    await flush();
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'z' })).toBeNull();
    m.dispose();
  });

  it('Reload rows that ends in an error, not a read, leaves the draft stale with its changes', async () => {
    const m = setup();
    await flush();
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'b' })).toBeNull();
    expect(m.prepareReload()).toBeNull();
    m.result.set({
      ...resultOf('op-2'),
      status: 'error',
      payload: undefined,
      error: { code: 'QUERY_FAILED', message: 'relation does not exist', retryable: false }
    } as unknown as SqlResult);
    await flush();
    expect(m.state.peek()).toBe('stale');
    expect(m.count.peek()).toBe(1);
    // A later read does not move the stale draft: the reload ended.
    m.result.set(resultOf('op-3'));
    await flush();
    expect(m.state.peek()).toBe('stale');
    m.dispose();
  });

  it('Reload rows moves a new row to the new field of its column, and drops one whose column was made again', async () => {
    const m = setup({
      'op-1': insertable('s1', 'f1'),
      'op-2': insertable('s2', 'f9'),
      'op-3': insertable('s3', 'f7', 5)
    });
    await flush();
    const added = m.addRow();
    if (!('draftId' in added)) throw new Error(added.reason);
    expect(m.setNewValue(added.draftId, 'f1', { kind: 'value', text: 'hello' })).toBeNull();
    expect(m.newRows.peek()).toEqual([{ draftId: added.draftId, text: "note = 'hello'" }]);
    expect(m.prepareReload()).toBeNull();
    m.result.set(resultOf('op-2'));
    await flush();
    expect(m.changes()?.changes).toEqual([
      { kind: 'insert', draftId: added.draftId, values: { f9: { kind: 'value', text: 'hello' } } }
    ]);
    // `note` made again is another attribute: the new row would lose its value, so it goes whole.
    expect(m.prepareReload()).toBeNull();
    m.result.set(resultOf('op-3'));
    await flush();
    expect(m.count.peek()).toBe(0);
    expect(m.toast.info).toHaveBeenCalledWith('1 change dropped', {
      detail: 'The new read cannot take a new row.'
    });
    m.dispose();
  });

  it('a new row with no value reads "all defaults"', async () => {
    const m = setup({ 'op-1': insertable('s1', 'f1') });
    await flush();
    const added = m.addRow();
    expect(added).toMatchObject({ draftId: expect.any(String) });
    expect(m.newRows.peek().map((row) => row.text)).toEqual(['all defaults']);
    m.dispose();
  });

  it('a held draft refuses a revert, an undo, a removed new row and a reload, and keeps them', async () => {
    const m = setup({ 'op-1': insertable('s1', 'f1') });
    await flush();
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'z' })).toBeNull();
    expect(m.deleteRows(['s1-r1'])).toBeNull();
    const added = m.addRow();
    if (!('draftId' in added)) throw new Error(added.reason);
    m.setBusy(true);
    expect(m.revertCell('s1-r0', 'c1')).toBe(BUSY_DRAFT_TEXT);
    expect(m.undoDelete('s1-r1')).toBe(BUSY_DRAFT_TEXT);
    expect(m.removeNewRow(added.draftId)).toBe(BUSY_DRAFT_TEXT);
    expect(m.prepareReload()).toBe(BUSY_DRAFT_TEXT);
    expect(m.count.peek()).toBe(3);
    m.setBusy(false);
    m.dispose();
  });

  it('revertCell takes a staged cell back to the read, and the last one ends the draft', async () => {
    const m = setup();
    await flush();
    expect(m.setCell('s1-r0', 'c1', { kind: 'value', text: 'z' })).toBeNull();
    expect(m.setCell('s1-r1', 'c1', { kind: 'value', text: 'y' })).toBeNull();
    expect(m.revertCell('s1-r0', 'c1')).toBeNull();
    expect(m.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 's1-r1', values: { c1: { kind: 'value', text: 'y' } } }
    ]);
    expect(m.revertCell('s1-r1', 'c1')).toBeNull();
    expect(m.count.peek()).toBe(0);
    expect(m.changes()).toBeNull();
    expect(m.stagedOperationId()).toBeNull();
    m.dispose();
  });

  it('finds a shown row by its key cells; none when two rows share it or the server refused it', async () => {
    const shared: PgResultEdit = {
      ...editOf('s1'),
      rowTokens: ['s1-r0', 's1-r1', 's1-r2', 's1-r3'],
      rowRefusals: { 's1-r3': 'ambiguous-key' }
    } as PgResultEdit;
    const m = setup({ 'op-1': shared });
    m.result.set(
      resultOf('op-1', 'read', [
        ['1', 'a'],
        ['2', 'b'],
        ['2', 'c'],
        ['3', 'd']
      ])
    );
    await flush();
    expect(m.keyOfToken('s1-r0')).toEqual(['1']);
    expect(m.keyOfToken('gone')).toBeNull();
    expect(m.tokenOfKey(['1'])).toBe('s1-r0');
    expect(m.tokenOfKey(['2'])).toBeNull();
    expect(m.tokenOfKey(['3'])).toBeNull();
    expect(m.tokenOfKey(['4'])).toBeNull();
    m.dispose();
  });

  it('names a column by its ID, and gives an editable column its ID by name only', async () => {
    const m = setup();
    expect(m.columnNameOf('c1')).toBeNull();
    expect(m.columnIdOf('note')).toBeNull();
    await flush();
    expect(m.columnNameOf('c1')).toBe('note');
    expect(m.columnNameOf('c9')).toBeNull();
    expect(m.columnIdOf('note')).toBe('c1');
    // `id` is a key the login does not change.
    expect(m.columnIdOf('id')).toBeNull();
    m.dispose();
  });

  it('reads a shown cell as a value, NULL as NULL, and a cut value as none', async () => {
    const m = setup();
    m.result.set(
      resultOf('op-1', 'read', [
        ['1', 'a'],
        ['2', null]
      ])
    );
    expect(m.readValueOf('s1-r0', 'c1')).toBeNull();
    await flush();
    expect(m.readValueOf('s1-r0', 'c1')).toEqual({ kind: 'value', text: 'a' });
    expect(m.readValueOf('s1-r1', 'c1')).toEqual({ kind: 'null' });
    const cut = resultOf('op-1', 'read', [['1', 'a']]);
    const table = cut.payload as { rows: unknown[][] };
    table.rows[0] = ['1', { kind: 'truncated', prefix: 'abc', originalBytes: 9000 }];
    m.result.set(cut);
    expect(m.readValueOf('s1-r0', 'c1')).toBeNull();
    m.dispose();
  });

  it('a change the server could not count is reported again after a pause', async () => {
    vi.useFakeTimers();
    try {
      const setPending = vi
        .fn(async (_input: { tabId: string; count: number }) => {})
        .mockRejectedValueOnce(new Error('sidecar busy'));
      const host = defineController((ctx) =>
        createProviderMutation(ctx, {
          tabId: 't1',
          connectionId: signal<string | undefined>('pg1'),
          database: signal<string | undefined>('shop'),
          revision: signal<number | undefined>(3),
          result: signal<SqlResult | null>(resultOf('op-1'))
        })
      );
      const c = createTestController(host, {
        deps: {
          trpc: {
            providerMutations: {
              editState: { query: async () => editOf('s1') },
              setPending: { mutate: setPending }
            }
          },
          events: createAppEvents(),
          clipboard: { writeText: async () => {} }
        } as never,
        props: undefined as never
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(setPending).toHaveBeenCalledTimes(1);
      expect(setPending).toHaveBeenLastCalledWith({ tabId: 't1', count: 0 });
      await vi.advanceTimersByTimeAsync(1999);
      expect(setPending).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(setPending).toHaveBeenCalledTimes(2);
      expect(setPending).toHaveBeenLastCalledWith({ tabId: 't1', count: 0 });
      c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

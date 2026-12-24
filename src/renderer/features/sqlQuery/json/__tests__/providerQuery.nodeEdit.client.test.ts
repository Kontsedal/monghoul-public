import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { CUT_VALUE_TEXT } from '@renderer/features/sqlQuery/edit/providerMutationDraft';
import { createProviderEdit } from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import {
  BUSY_DRAFT_TEXT,
  createProviderMutation,
  STALE_DRAFT_TEXT
} from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import {
  JSONB_NUL_TEXT,
  NODE_GONE_TEXT,
  NUMBER_INPUT_TEXT
} from '@renderer/features/sqlQuery/json/providerJsonEdit';
import { STAGED_KEYWORD_TEXT } from '@renderer/features/sqlQuery/json/providerQuery.nodeEdit';
import { createAppEvents } from '@renderer/platform/events';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import {
  COLUMN_EDIT_REFUSAL_TEXT,
  type PgResultEdit
} from '@shared/providers/postgresql/postgresqlEdit';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

/**
 * The edit of a node of a JSON cell's tree: the value at a key, in the edit bar, staged as the
 * whole new text of the cell.
 */

const col = (ordinal: number, name: string, typeOid: number, typeName: string) =>
  ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid,
    typeName,
    format: 'postgres-text',
    category: typeOid === 3802 || typeOid === 114 ? 'json' : 'integer'
  }) as SqlColumn;

const DOC = '{"a": 1, "b": {"n": 1.50}, "big": 12345678901234567890}';

const RESULT: SqlResult = {
  version: 1,
  providerId: 'postgresql',
  operationId: 'op',
  requestDigest: 'd',
  status: 'success',
  executedAt: 'x',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  resultLimit: 1000,
  statementClass: 'read',
  payload: {
    kind: 'tabular',
    columns: [col(0, 'id', 23, 'int4'), col(1, 'doc', 3802, 'jsonb'), col(2, 'raw', 114, 'json')],
    rows: [
      ['1', DOC, '{"x": 1}'],
      ['2', null, '[1, 2]'],
      ['3', { kind: 'truncated', prefix: '{', originalBytes: 2_000_000 }, '"s"']
    ],
    completeness: {
      rowsComplete: true,
      valuesComplete: false,
      reason: 'value-limit',
      continuation: null,
      rerunRequired: false
    }
  }
};

const FACTS: PgResultEdit = {
  editable: true,
  snapshotId: 's1',
  relation: { schema: 'scratch', name: 'profiles' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'doc', attnum: 2, type: 'jsonb', refusal: null },
    { columnId: 'c2', name: 'raw', attnum: 3, type: 'json', refusal: null }
  ],
  rowTokens: ['r0', 'r1', 'r2'],
  insert: { fields: [], refusal: null },
  canDelete: true
};

async function setup() {
  const result = signal<SqlResult | null>(RESULT);
  const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn() };
  const host = defineController((ctx) => {
    const grid = createProviderGrid(ctx, {
      tabId: 't1',
      record: signal({
        table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 },
        view: 'table'
      } as unknown as ProviderQueryTab),
      result,
      previous: signal(false),
      runs: { placed: signal(new Map()), execute: vi.fn() } as unknown as RunSubmissions
    });
    const mutation = createProviderMutation(ctx, {
      tabId: 't1',
      connectionId: signal('pg1'),
      database: signal('shop'),
      revision: signal(1),
      result
    });
    const edit = createProviderEdit(ctx, {
      mutation,
      result,
      displayColumns: grid.displayColumns,
      pageIndexes: grid.pageIndexes
    });
    return { grid, mutation, edit };
  });
  const c = createTestController(host, {
    deps: {
      trpc: { providerMutations: { editState: { query: async () => FACTS } } },
      events: createAppEvents(),
      toast,
      clipboard: { writeText: async () => {} }
    } as never,
    props: undefined as never
  });
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  return { ...c.api, toast, result };
}

/** The staged text of row 0's `doc`. */
const stagedDoc = (m: Awaited<ReturnType<typeof setup>>) => {
  const value = m.edit.stagedOf(0, 'c1');
  return value?.kind === 'value' ? value.text : undefined;
};

describe('the node edit of a JSON cell', () => {
  it('opens on a node with its exact text, and stages the whole new text of the cell', async () => {
    const m = await setup();
    expect(m.edit.node.start(0, 'c1', ['b', 'n'], 'doc.b.n')).toBeNull();
    expect(m.edit.node.editing.peek()).toMatchObject({
      kind: 'number',
      text: '1.50',
      label: 'doc · jsonb · doc.b.n',
      jsonb: true
    });
    expect(m.edit.active.peek()).toEqual({ rowIndex: 0, columnId: 'c1', target: 'node' });
    m.edit.node.setText('2.25');
    expect(m.edit.node.save()).toBe(true);
    expect(m.edit.node.editing.peek()).toBeNull();
    expect(stagedDoc(m)).toBe('{"a": 1, "b": {"n": 2.25}, "big": 12345678901234567890}');
    expect(m.mutation.changes()?.changes).toHaveLength(1);
  });

  it("two node edits of one cell are one change, the second on the first one's text", async () => {
    const m = await setup();
    m.edit.node.start(0, 'c1', ['a'], 'doc.a');
    m.edit.node.setKind('string');
    m.edit.node.setText('say "hi"');
    expect(m.edit.node.save()).toBe(true);
    m.edit.node.start(0, 'c1', ['b'], 'doc.b');
    expect(m.edit.node.editing.peek()).toMatchObject({ kind: 'json', text: '{"n": 1.50}' });
    m.edit.node.setText('[true, null]');
    expect(m.edit.node.save()).toBe(true);
    expect(stagedDoc(m)).toBe(
      '{"a": "say \\"hi\\"", "b": [true, null], "big": 12345678901234567890}'
    );
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: stagedDoc(m) } } }
    ]);
  });

  it('a bad input keeps the bar open with the reason; jsonb refuses U+0000, json takes it', async () => {
    const m = await setup();
    m.edit.node.start(0, 'c1', ['a'], 'doc.a');
    m.edit.node.setText('01');
    expect(m.edit.node.save()).toBe(false);
    expect(m.edit.node.editing.peek()?.error).toBe(NUMBER_INPUT_TEXT);
    m.edit.node.setKind('string');
    expect(m.edit.node.editing.peek()?.error).toBeUndefined();
    m.edit.node.setText('a\u0000b');
    expect(m.edit.node.save()).toBe(false);
    expect(m.edit.node.editing.peek()?.error).toBe(JSONB_NUL_TEXT);
    m.edit.node.cancel();
    m.edit.node.start(0, 'c2', ['x'], 'raw.x');
    m.edit.node.setKind('string');
    m.edit.node.setText('a\u0000b');
    expect(m.edit.node.save()).toBe(true);
  });

  it('a node gone from the text, a staged NULL, a key column, a cut value: each says why', async () => {
    const m = await setup();
    m.edit.node.start(0, 'c1', ['b', 'n'], 'doc.b.n');
    // Another change lands meanwhile and drops the node.
    m.mutation.setCell('r0', 'c1', { kind: 'value', text: '{"a": 9}' });
    expect(m.edit.node.save()).toBe(false);
    expect(m.edit.node.editing.peek()?.error).toBe(NODE_GONE_TEXT);
    expect(m.edit.node.start(0, 'c1', ['zzz'], 'doc.zzz')).toBe(NODE_GONE_TEXT);
    m.edit.stageCell(0, 'c1', { kind: 'null' });
    expect(m.edit.node.start(0, 'c1', ['a'], 'doc.a')).toBe(STAGED_KEYWORD_TEXT('NULL'));
    expect(m.edit.node.start(0, 'c0', [], 'id')).toBe(COLUMN_EDIT_REFUSAL_TEXT.key);
    expect(m.edit.node.start(2, 'c1', [], 'doc')).toBe(CUT_VALUE_TEXT);
  });

  it('one edit at a time: a cell edit closes a node edit and the other way round', async () => {
    const m = await setup();
    m.edit.node.start(0, 'c1', ['a'], 'doc.a');
    expect(m.edit.start(0, 'c2')).toBeNull();
    expect(m.edit.node.editing.peek()).toBeNull();
    expect(m.edit.active.peek()).toMatchObject({ rowIndex: 0, columnId: 'c2' });
    m.edit.node.start(1, 'c2', [0], 'raw.[0]');
    expect(m.edit.editing.peek()).toBeNull();
    // A node edits in the bar.
    expect(m.edit.active.peek()).toEqual({ rowIndex: 1, columnId: 'c2', target: 'node' });
  });

  it('a new result closes the node edit', async () => {
    const m = await setup();
    m.edit.node.start(0, 'c1', ['a'], 'doc.a');
    m.result.set({ ...RESULT, operationId: 'op2' });
    expect(m.edit.node.editing.peek()).toBeNull();
  });

  it('Unset Field removes a member and stages; an array item says why', async () => {
    const m = await setup();
    expect(m.edit.node.unset(0, 'c1', ['b'])).toBe(true);
    expect(stagedDoc(m)).toBe('{"a": 1, "big": 12345678901234567890}');
    expect(m.edit.node.unset(1, 'c2', [0])).toBe(false);
    expect(m.toast.error).toHaveBeenCalledWith('The change was not staged', {
      detail: 'An array item cannot be removed here. Set it to null.'
    });
  });

  it('textOf gives the exact source text, from the staged text when there is one', async () => {
    const m = await setup();
    expect(m.edit.node.textOf(0, 'c1', ['b', 'n'])).toBe('1.50');
    expect(m.edit.node.textOf(0, 'c1', ['big'])).toBe('12345678901234567890');
    m.edit.node.unset(0, 'c1', ['big']);
    expect(m.edit.node.textOf(0, 'c1', ['big'])).toBeNull();
    // Discard: the read's text again.
    m.mutation.discard();
    expect(m.edit.node.textOf(0, 'c1', ['big'])).toBe('12345678901234567890');
  });
});

describe('a held draft, and saves after other changes', () => {
  it('a held draft refuses a node edit before the bar opens', async () => {
    const m = await setup();
    m.mutation.setBusy(true);
    expect(m.edit.node.start(0, 'c1', ['a'], 'doc.a')).toBe(BUSY_DRAFT_TEXT);
    expect(m.edit.node.refusal(0, 'c1', ['a'])).toBe(BUSY_DRAFT_TEXT);
    m.mutation.setBusy(false);
    m.edit.node.start(0, 'c1', ['a'], 'doc.a');
    m.edit.node.setText('4');
    m.mutation.setBusy(true);
    expect(m.edit.node.save()).toBe(false);
    expect(m.edit.node.editing.peek()?.error).toBe(BUSY_DRAFT_TEXT);
    expect(m.mutation.count.peek()).toBe(0);
  });

  it('a save after a Revert or a Discard starts from the read, not from the dropped change', async () => {
    const m = await setup();
    for (const discard of [false, true]) {
      m.mutation.setCell('r0', 'c1', { kind: 'value', text: '{"a": 1, "b": {"n": 9}, "big": 1}' });
      m.edit.node.start(0, 'c1', ['a'], 'doc.a');
      m.edit.node.setText('4');
      if (discard) m.mutation.discard();
      else m.mutation.revertCell('r0', 'c1');
      expect(m.edit.node.save()).toBe(true);
      expect(stagedDoc(m)).toBe('{"a": 4, "b": {"n": 1.50}, "big": 12345678901234567890}');
      m.mutation.discard();
    }
  });

  it('a deleted row and a stale draft refuse the save', async () => {
    const m = await setup();
    m.edit.node.start(0, 'c1', ['a'], 'doc.a');
    m.edit.node.setText('4');
    m.mutation.deleteRows(['r0']);
    expect(m.edit.node.save()).toBe(false);
    expect(m.edit.node.editing.peek()?.error).toContain('deletion');
    m.mutation.undoDelete('r0');
    // A draft turns stale only with a change in it.
    m.mutation.setCell('r0', 'c2', { kind: 'value', text: '{"x": 2}' });
    m.mutation.markStale();
    expect(m.edit.node.save()).toBe(false);
    expect(m.edit.node.editing.peek()?.error).toBe(STALE_DRAFT_TEXT);
  });

  it('a string over 1 MiB is refused by the draft', async () => {
    const m = await setup();
    m.edit.node.start(0, 'c1', ['a'], 'doc.a');
    m.edit.node.setKind('string');
    m.edit.node.setText('é'.repeat(524_288));
    expect(m.edit.node.save()).toBe(false);
    expect(m.edit.node.editing.peek()?.error).toBe('A value is over 1 MiB.');
    expect(m.mutation.count.peek()).toBe(0);
  });
});

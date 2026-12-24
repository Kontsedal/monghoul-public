import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createProviderEdit } from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import {
  BUSY_DRAFT_TEXT,
  createProviderMutation
} from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import {
  ARRAY_ITEM_UNSET_TEXT,
  ROOT_UNSET_TEXT
} from '@renderer/features/sqlQuery/json/providerJsonEdit';
import type { JsonNodeTarget } from '@renderer/features/sqlQuery/json/providerQuery.nodeMenu';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { createAppEvents } from '@renderer/platform/events';
import type { ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { PgResultEdit } from '@shared/providers/postgresql/postgresqlEdit';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

/**
 * The menu of a node of a JSON cell's tree: MongoDB's node rows over a SQL result.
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

async function setup(shown: SqlResult = RESULT, facts: PgResultEdit = FACTS) {
  const result = signal<SqlResult | null>(shown);
  const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn() };
  const clipboard = { writeText: vi.fn(async (_text: string) => {}) };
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
    const menus = createResultMenus(ctx, {
      result,
      grid,
      tabId: 't1',
      connectionId: signal('pg1'),
      edit,
      mutation
    });
    return { grid, mutation, edit, menus };
  });
  const c = createTestController(host, {
    deps: {
      trpc: { providerMutations: { editState: { query: async () => facts } } },
      events: createAppEvents(),
      toast,
      clipboard,
      modals: { openRegistry: vi.fn() }
    } as never,
    props: undefined as never
  });
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  return { ...c.api, toast, result, clipboard };
}

const target = (segments: JsonNodeTarget['segments'], operationId = 'op'): JsonNodeTarget => ({
  kind: 'node',
  operationId,
  rowIndex: 0,
  columnId: 'c1',
  segments,
  path: ['doc', ...segments.map((s) => (typeof s === 'number' ? `[${s}]` : s))].join('.'),
  key: segments.length === 0 ? 'doc' : String(segments[segments.length - 1])
});

const rows = (sections: ActionMenuSection[]) =>
  sections.map((s) => `${s.id}: ${s.items.map((item) => item.label).join(', ')}`);
const item = (sections: ActionMenuSection[], id: string) =>
  sections.flatMap((s) => s.items).find((row) => row.id === id) as
    | { disabled?: boolean; disabledReason?: string; id: string }
    | undefined;
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('the node menu of a JSON cell', () => {
  it("MongoDB's node rows, sections and order, on an editable result", async () => {
    const m = await setup();
    expect(rows(m.menus.node.sectionsFor(target(['b', 'n'])))).toEqual([
      'edit: Edit Value, Unset Field',
      'copy: Copy Value, Copy Key, Copy Path',
      'document-actions: Select Row, Insert Row'
    ]);
  });

  it('Unset Field is off on the value itself and on an array item, with the reason', async () => {
    const m = await setup();
    expect(item(m.menus.node.sectionsFor(target([])), 'mongodb.document.unsetField')).toMatchObject(
      { disabled: true, disabledReason: ROOT_UNSET_TEXT }
    );
    const array = { ...target([0]), columnId: 'c2', rowIndex: 1 };
    expect(item(m.menus.node.sectionsFor(array), 'mongodb.document.unsetField')).toMatchObject({
      disabled: true,
      disabledReason: ARRAY_ITEM_UNSET_TEXT
    });
  });

  it('Edit Value opens the bar on the node; Unset Field stages the cell without the member', async () => {
    const m = await setup();
    expect(m.menus.node.dispatch('mongodb.document.editValue', target(['a']))).toBe(true);
    expect(m.edit.node.editing.peek()).toMatchObject({ segments: ['a'], text: '1' });
    m.edit.node.cancel();
    expect(m.menus.node.dispatch('mongodb.document.unsetField', target(['b']))).toBe(true);
    const staged = m.edit.stagedOf(0, 'c1');
    expect(staged?.kind === 'value' && staged.text).toBe('{"a": 1, "big": 12345678901234567890}');
  });

  it('Copy Value keeps the digits; Copy Key and Copy Path copy the names', async () => {
    const m = await setup();
    m.menus.node.dispatch('result.copyValue', target(['big']));
    m.menus.node.dispatch('result.copyValue', target(['b', 'n']));
    m.menus.node.dispatch('result.copyFieldName', target(['b', 'n']));
    m.menus.node.dispatch('result.copyFieldPath', target(['b', 'n']));
    await flush();
    expect(m.clipboard.writeText.mock.calls.map((call) => call[0])).toEqual([
      '12345678901234567890',
      '1.50',
      'n',
      'doc.b.n'
    ]);
  });

  it('a menu opened on an older result acts on nothing', async () => {
    const m = await setup();
    expect(m.menus.node.dispatch('mongodb.document.unsetField', target(['b'], 'old'))).toBe(false);
    expect(m.edit.stagedOf(0, 'c1')).toBeUndefined();
  });

  it("a ClickHouse result's JSON cell: the edit rows are off with the column's reason", async () => {
    const m = await setup(
      { ...RESULT, providerId: 'clickhouse' } as SqlResult,
      {
        ...FACTS,
        columns: FACTS.columns.map((c) =>
          c.columnId === 'c1' ? { ...c, refusal: 'type' as const } : c
        )
      } as PgResultEdit
    );
    const sections = m.menus.node.sectionsFor(target(['a']));
    expect(item(sections, 'mongodb.document.editValue')).toMatchObject({
      disabled: true,
      disabledReason: 'This column type cannot be edited yet.'
    });
    expect(item(sections, 'result.copyValue')?.disabled).toBeFalsy();
  });
});

describe('a held draft', () => {
  it('Edit Value and Unset Field are off with the held-draft reason', async () => {
    const m = await setup();
    m.mutation.setBusy(true);
    const sections = m.menus.node.sectionsFor(target(['a']));
    for (const id of ['mongodb.document.editValue', 'mongodb.document.unsetField']) {
      expect(item(sections, id)).toMatchObject({ disabled: true, disabledReason: BUSY_DRAFT_TEXT });
    }
  });
});

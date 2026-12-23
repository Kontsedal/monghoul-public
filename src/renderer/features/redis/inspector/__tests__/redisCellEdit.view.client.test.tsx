import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { createRedisCellEdit } from '@renderer/features/redis/inspector/redisInspector.cellEdit';
import { createRedisInspectorEdit } from '@renderer/features/redis/inspector/redisInspector.edit';
import { createRedisEditForm } from '@renderer/features/redis/inspector/redisInspector.editForm';
import {
  BINARY_EDIT_TEXT,
  base64OfText,
  editTypeOf,
  OFF_PAGE_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editRules';
import { RedisKeyInspector } from '@renderer/features/redis/inspector/redisKeyInspector';
import { createRedisTable } from '@renderer/features/redis/redisTable';
import { CELL_EDIT_HINT, SCORE_EDIT_HINT } from '@renderer/features/redis/values/redisTableValue';
import { SCORE_TEXT } from '@shared/providers/redis/redisChangePlans';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The key inspector's value grid edits a value in its cell through the real result grid and the
 * SQL grid's anchored editor: a double-click opens it, Enter stages into the pending list, Escape
 * cancels, a binary cell says why it opens nothing, and a score refuses text. The row menu's Edit
 * Value opens the same editor. The pager offers the page size over the loaded rows.
 */

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ getKeys: () => [], registerCommand: () => () => {} })
}));
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number; estimateSize: (index: number) => number }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        size: options.estimateSize(index),
        start: index * 26
      })),
    getTotalSize: () => options.count * 26,
    measure: () => {},
    scrollToIndex: () => {},
    getOffsetForIndex: () => [0, 'auto'] as const
  })
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const KEY = base64OfText('session:42');

function payloadOf(names: string[], rows: SqlCell[][]): TabularPayload {
  return {
    kind: 'tabular',
    columns: names.map((name, ordinal) => ({
      id: `c${ordinal}`,
      ordinal,
      name,
      typeName: 'bulk',
      format: 'redis-text',
      category: 'text' as const
    })),
    rows,
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  };
}

const HASH = payloadOf(
  ['field', 'value'],
  [
    ['token', 'a1b2'],
    ['user', '7'],
    ['blob', { kind: 'bytes', hex: 'ff', originalBytes: 1 }]
  ]
);

function mount(type: string, payload: TabularPayload, next: string | null = null) {
  const state = {
    base64: KEY,
    phase: 'done',
    goTo: false,
    answer: 'ok',
    type,
    write: 'allowed',
    fact: { key: KEY, state: 'ok', type, size: { command: 'LEN', count: '10' } },
    value: { shape: 'table', table: payload },
    page: { cursor: '0', next, unit: 'fields', kept: payload.rows.length, cut: null }
  } as RedisInspectorState;
  const host = defineController((ctx) => {
    const edit = createRedisInspectorEdit(ctx, {
      current: () => ({ key: KEY, expect: type, type: editTypeOf(type)! }),
      applyPlan: vi.fn(),
      prepareApply: vi.fn(),
      confirm: vi.fn(),
      copy: vi.fn(),
      refresh: vi.fn(),
      reads: () => 1,
      toastError: vi.fn()
    });
    let form: ReturnType<typeof createRedisEditForm> | undefined;
    let cellOf: ReturnType<typeof createRedisCellEdit> | undefined;
    const table = createRedisTable(ctx, {
      tabId: 't1',
      payload: signal(payload),
      resultKey: signal(`${KEY}:${type}`),
      extras: { sectionsFor: (target) => form?.sectionsFor(target) ?? [] }
    });
    form = createRedisEditForm(ctx, {
      state: signal(state),
      payload: table.payload,
      resultKey: table.resultKey,
      selection: table.grid.selection,
      refusal: signal(null),
      draftBusy: edit.busy,
      stale: edit.stale,
      keyBusy: signal(false),
      stage: (change) => edit.stage(change),
      openInCell: (row) => (cellOf ? cellOf.openRow(row) : OFF_PAGE_TEXT)
    });
    const cell = createRedisCellEdit(ctx, {
      state: signal(state),
      payload: table.payload,
      pageIndexes: table.grid.pageIndexes,
      draft: edit.draft,
      refusal: signal(null),
      form,
      unstage: (id) => edit.unstage(id)
    });
    cellOf = cell;
    return { edit, form, table: { ...table, edit: cell } };
  });
  const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const c = createTestController(host, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: async () => {} } } },
      toast,
      clipboard: { writeText: async () => {} },
      modals: { openRegistry: vi.fn() }
    } as never,
    props: undefined as never
  });
  const loadMore = vi.fn();
  const bridge = {
    inspector: state,
    database: 0,
    connectionId: 'rd1',
    write: 'allowed',
    pinIds: new Set(),
    inspectorCanLoadMore: next !== null,
    readCount: 1,
    inspectorSmall: true,
    closeInspector: vi.fn(),
    refreshInspector: vi.fn(),
    stopInspector: vi.fn(),
    loadMoreInspector: loadMore,
    keyActions: { copyName: vi.fn(), copyBase64: vi.fn(), togglePin: vi.fn() },
    edit: c.api.edit,
    editRefusal: null,
    keyWrites: { busy: signal(false), outcome: signal(null) },
    inspectorTable: c.api.table,
    rowEdit: c.api.form
  } as unknown as RedisBrowserBridge;
  render(<RedisKeyInspector c={bridge} />);
  return { toast, loadMore, grid: c.api.table.grid, dispose: () => c.dispose() };
}

const field = () => screen.getByTestId('edit-value') as HTMLInputElement;
const staged = () =>
  within(screen.getByRole('list', { name: 'Staged changes' }))
    .queryAllByRole('listitem')
    .map((item) => item.textContent);

describe('the value grid edits a value in its cell', () => {
  it('a double-click opens the anchored editor; Enter stages into the pending list', () => {
    const m = mount('hash', HASH);
    expect(screen.getByText(CELL_EDIT_HINT)).toBeTruthy();
    fireEvent.doubleClick(screen.getByTestId('cell value, row 2'));
    expect(screen.getByTestId('anchored-editor')).toBeTruthy();
    expect(field().value).toBe('7');
    expect(field().getAttribute('aria-label')).toBe('Edit Value of user');
    // The bar names the field it edits, so it is not an empty bar with two buttons.
    expect(screen.getByTestId('edit-label').textContent).toBe('Value of user');
    fireEvent.change(field(), { target: { value: '8' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(staged()).toEqual(['ChangedSet field "user" to "8"Undo']);
    // The cell shows the staged value with the staged mark.
    const cell = screen.getByTestId('cell value, row 2');
    expect(cell.textContent).toBe('8');
    expect(cell.getAttribute('title')).toMatch(/Staged change/);
    m.dispose();
  });

  it('Escape cancels and stages nothing', () => {
    const m = mount('hash', HASH);
    fireEvent.doubleClick(screen.getByTestId('cell value, row 1'));
    fireEvent.change(field(), { target: { value: 'x' } });
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(screen.queryByTestId('redis-draft-strip')).toBeNull();
    m.dispose();
  });

  it('a binary cell and a field name open nothing and say why', () => {
    const m = mount('hash', HASH);
    fireEvent.doubleClick(screen.getByTestId('cell value, row 3'));
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.toast.warning).toHaveBeenCalledWith(expect.any(String), {
      detail: BINARY_EDIT_TEXT
    });
    fireEvent.doubleClick(screen.getByTestId('cell field, row 1'));
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.toast.warning).toHaveBeenCalledTimes(2);
    m.dispose();
  });

  it('a score takes a number and refuses text under the field', () => {
    const zset = payloadOf(
      ['member', 'score'],
      [
        ['alice', '1'],
        ['bob', '2']
      ]
    );
    const m = mount('zset', zset);
    // The footer names the score, which is what a double-click edits.
    expect(screen.getByText(SCORE_EDIT_HINT)).toBeTruthy();
    expect(screen.queryByText(CELL_EDIT_HINT)).toBeNull();
    fireEvent.doubleClick(screen.getByTestId('cell score, row 1'));
    fireEvent.change(field(), { target: { value: 'abc' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(screen.getByTestId('edit-error').textContent).toBe(SCORE_TEXT);
    expect(field().value).toBe('abc');
    fireEvent.change(field(), { target: { value: '5' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(staged()).toEqual(['ChangedSet the score of "alice" to 5Undo']);
    m.dispose();
  });

  it("the row menu's Edit Value opens the cell editor on its cell", async () => {
    const m = mount('hash', HASH);
    fireEvent.contextMenu(screen.getByTestId('cell field, row 1'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Edit Value/ }));
    expect(screen.queryByTestId('redis-edit-form')).toBeNull();
    expect(field().value).toBe('a1b2');
    m.dispose();
  });

  it('a long value opens in the text box, where Ctrl+Enter stages', () => {
    const long = 'x'.repeat(300);
    const m = mount('hash', payloadOf(['field', 'value'], [['note', long]]));
    fireEvent.doubleClick(screen.getByTestId('cell value, row 1'));
    expect(field().tagName).toBe('TEXTAREA');
    fireEvent.change(field(), { target: { value: `${long}y` } });
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true });
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(staged()).toHaveLength(1);
    m.dispose();
  });
});

describe('the page size of a value table', () => {
  it('a wide table offers the page size; a typed amount pages the loaded rows', () => {
    const m = mount('hash', HASH, 'next');
    const picker = screen.getByTitle('Change page size');
    expect(picker.textContent).toBe('100/page');
    // A size over the loaded rows is one page, and Load more stays in the footer.
    expect(screen.queryByTestId('pagination-next')).toBeNull();
    expect(screen.getByTestId('redis-value-more')).toBeTruthy();
    fireEvent.click(picker);
    const input = screen.getByLabelText(/Rows per page/);
    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(m.grid.pageSize.peek()).toBe(2);
    expect(screen.getByTestId('pagination-page-input').textContent).toBe('1/2');
    expect(screen.getByTestId('redis-value-more')).toBeTruthy();
    fireEvent.click(screen.getByTestId('redis-value-more'));
    expect(m.loadMore).toHaveBeenCalled();
    m.dispose();
  });

  it('a narrow table hides the picker', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 300,
      height: 400,
      top: 0,
      left: 0,
      right: 300,
      bottom: 400,
      x: 0,
      y: 0,
      toJSON: () => ({})
    });
    const m = mount('hash', HASH);
    act(() => {});
    expect(screen.queryByTitle('Change page size')).toBeNull();
    m.dispose();
  });
});

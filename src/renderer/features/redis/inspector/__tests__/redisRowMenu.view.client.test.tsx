import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { installMenuKey } from '@renderer/components/menu/menuKey';
import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { createRedisEditForm } from '@renderer/features/redis/inspector/redisInspector.editForm';
import {
  base64OfText,
  OFF_PAGE_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editRules';
import { RedisKeyInspector } from '@renderer/features/redis/inspector/redisKeyInspector';
import { createRedisTable } from '@renderer/features/redis/redisTable';
import { CELL_EDIT_HINT, ROW_MENU_HINT } from '@renderer/features/redis/values/redisTableValue';
import type { TabularPayload } from '@shared/providers/tabular';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A row's edits in its menu: the key inspector's hash table in the real result grid, its row menu
 * with Edit Value and the red Delete Field, the form that takes the value area while it is open,
 * and the footer's hint. The menu key opens the same menu. Edit Value opens the cell editor when
 * its cell is on view (`redisCellEdit.view.client.test.tsx`); here the cell editor refuses, so the form
 * opens.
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

// The window's Shift+F10 and Menu key (`main.tsx` installs it).
let uninstallMenuKey = () => {};
beforeEach(() => {
  uninstallMenuKey = installMenuKey(document);
});
afterEach(() => {
  uninstallMenuKey();
  cleanup();
});

const KEY = base64OfText('session:42');
const PAYLOAD: TabularPayload = {
  kind: 'tabular',
  columns: ['field', 'value'].map((name, ordinal) => ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeName: 'bulk',
    format: 'redis-text',
    category: 'text' as const
  })),
  rows: [
    ['token', 'a1b2'],
    ['user', '7']
  ],
  completeness: {
    rowsComplete: true,
    valuesComplete: true,
    reason: 'complete',
    continuation: null,
    rerunRequired: false
  }
};
const STATE = {
  base64: KEY,
  phase: 'done',
  goTo: false,
  answer: 'ok',
  type: 'hash',
  write: 'allowed',
  fact: { key: KEY, state: 'ok', type: 'hash', size: { command: 'HLEN', count: '2' } },
  value: { shape: 'table', table: PAYLOAD }
} as RedisInspectorState;

function mount(refusal: string | null = null) {
  const stage = vi.fn((_change: unknown): string | null => null);
  const edit = {
    count: signal(0),
    lines: signal([]),
    stale: signal(null),
    busy: signal(false),
    outcome: signal(null),
    lastPart: signal(null),
    unchecked: signal(false),
    checking: signal(false),
    checkFailed: signal(null),
    canKeep: signal(false),
    stage
  };
  const host = defineController((ctx) => {
    let form: ReturnType<typeof createRedisEditForm> | undefined;
    const table = createRedisTable(ctx, {
      tabId: 't1',
      payload: signal(PAYLOAD),
      resultKey: signal(`${KEY}:hash`),
      extras: { sectionsFor: (target) => form?.sectionsFor(target) ?? [] }
    });
    form = createRedisEditForm(ctx, {
      state: signal(STATE),
      payload: table.payload,
      resultKey: table.resultKey,
      selection: table.grid.selection,
      refusal: signal(refusal),
      draftBusy: edit.busy,
      stale: edit.stale,
      keyBusy: signal(false),
      stage: (change) => stage(change),
      // The row is off the page: the form edits it.
      openInCell: () => OFF_PAGE_TEXT
    });
    return { table, form };
  });
  const c = createTestController(host, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: async () => {} } } },
      toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
      clipboard: { writeText: async () => {} },
      modals: { openRegistry: vi.fn() }
    } as never,
    props: undefined as never
  });
  const bridge = {
    inspector: STATE,
    database: 0,
    connectionId: 'rd1',
    write: 'allowed',
    pinIds: new Set(),
    inspectorCanLoadMore: false,
    readCount: 1,
    inspectorSmall: true,
    closeInspector: vi.fn(),
    refreshInspector: vi.fn(),
    stopInspector: vi.fn(),
    loadMoreInspector: vi.fn(),
    keyActions: { copyName: vi.fn(), copyBase64: vi.fn(), togglePin: vi.fn() },
    edit,
    editRefusal: refusal,
    keyWrites: { busy: signal(false), outcome: signal(null) },
    inspectorTable: c.api.table,
    rowEdit: c.api.form
  } as unknown as RedisBrowserBridge;
  render(<RedisKeyInspector c={bridge} />);
  return { stage, dispose: () => c.dispose() };
}

describe("a row's edits in its menu", () => {
  it('Edit Value that the cell editor refuses edits a short value in a row over the grid; Stage stages it', async () => {
    const m = mount();
    // A hash value edits in its cell, so the hint says so.
    expect(screen.getByText(CELL_EDIT_HINT)).toBeTruthy();
    // The toolbar holds Add Field, and the row actions too, off while no row is selected.
    expect(screen.getByTestId('redis-edit-add')).toBeTruthy();
    const editValue = screen.getByTestId('redis-edit-edit');
    expect(editValue.getAttribute('aria-disabled')).toBe('true');
    expect(editValue.title).toBe('Select one row first.');
    fireEvent.contextMenu(screen.getByTestId('cell value, row 2'));
    const remove = await screen.findByRole('menuitem', { name: /Delete Field/ });
    expect(remove).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Edit Value/ }));
    const form = await screen.findByTestId('redis-edit-form');
    expect(form.getAttribute('data-layout')).toBe('row');
    expect(screen.queryByTestId('redis-table-value')).not.toBeNull();
    const box = within(form).getByLabelText('Value of user');
    expect((box as HTMLTextAreaElement).value).toBe('7');
    fireEvent.change(box, { target: { value: '8' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Stage' }));
    expect(m.stage).toHaveBeenCalledWith({
      kind: 'hash-set',
      field: base64OfText('user'),
      before: base64OfText('7'),
      after: base64OfText('8')
    });
    expect(screen.queryByTestId('redis-edit-form')).toBeNull();
    expect(screen.getByTestId('redis-table-value')).toBeTruthy();
    m.dispose();
  });

  it('Delete Field stages at once with no confirm; Cancel of a form brings the grid back', async () => {
    const m = mount();
    fireEvent.contextMenu(screen.getByTestId('cell field, row 1'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Delete Field/ }));
    expect(m.stage).toHaveBeenCalledWith({
      kind: 'hash-delete',
      field: base64OfText('token'),
      before: base64OfText('a1b2')
    });
    fireEvent.contextMenu(screen.getByTestId('cell value, row 1'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Edit Value/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('redis-edit-form')).toBeNull();
    expect(screen.getByTestId('redis-table-value')).toBeTruthy();
    m.dispose();
  });

  it('the menu key opens the same menu, so the edits need no mouse', async () => {
    const m = mount();
    fireEvent.mouseDown(screen.getByTestId('cell value, row 1'));
    const host = screen.getByTestId('table-view-container');
    act(() => host.focus());
    fireEvent.keyDown(host, { key: 'F10', shiftKey: true });
    expect(await screen.findByRole('menuitem', { name: /Edit Value/ })).toBeTruthy();
    m.dispose();
  });

  it('a key the tab may not write has its row edits off with the reason, and no hint', async () => {
    const m = mount('This connection is read-only.');
    expect(screen.queryByText(ROW_MENU_HINT)).toBeNull();
    expect(screen.queryByText(CELL_EDIT_HINT)).toBeNull();
    fireEvent.contextMenu(screen.getByTestId('cell value, row 1'));
    expect(await screen.findByRole('menuitem', { name: /Copy Value/ })).toBeTruthy();
    // The rows say why, as the SQL grid's edit rows on a read-only connection.
    const editRow = screen.getByRole('menuitem', { name: 'Edit Value' });
    const deleteRow = screen.getByRole('menuitem', { name: 'Delete Field' });
    expect(editRow.getAttribute('aria-disabled')).toBe('true');
    expect(deleteRow.getAttribute('aria-disabled')).toBe('true');
    // The reason shows in the menu, not only in a title.
    expect(screen.getAllByText('This connection is read-only.').length).toBeGreaterThan(0);
    fireEvent.click(editRow);
    expect(screen.queryByTestId('redis-edit-form')).toBeNull();
    expect(m.stage).not.toHaveBeenCalled();
    m.dispose();
  });
});

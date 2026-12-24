import {
  headerMenu,
  LOADED_ROWS_SECTION_TITLE,
  NO_DEFAULT_VIEW,
  NOT_SORTED_TEXT,
  viewTabMenu
} from '@renderer/results/resultViewer.headerActions';
import { describe, expect, it, vi } from 'vitest';

/** The table header's and the view tab's menus. */

describe('the table header menu', () => {
  const handlers = () => ({
    copyName: vi.fn(),
    togglePin: vi.fn(),
    fitWidth: vi.fn(),
    sort: vi.fn()
  });

  it('copies the name, pins or unpins the column and fits its width', () => {
    const h = handlers();
    const sections = headerMenu({ column: 'name', pinned: false, sort: null }, h);
    expect(sections.map((section) => [section.id, section.title])).toEqual([
      ['copy', undefined],
      ['pin', undefined],
      ['loaded-sort', LOADED_ROWS_SECTION_TITLE]
    ]);
    const rows = sections.flatMap((section) => section.items);
    expect(rows.map((row) => [row.id, row.label, row.actionId, row.icon])).toEqual([
      ['copy-key', 'Copy Column Name', 'result.copyFieldName', 'key'],
      ['toggle-pin', 'Pin Column', 'result.column.togglePin', 'pin'],
      ['fit-width', 'Fit Column Width', 'result.column.fitWidth', 'fitWidth'],
      ['sort-asc', 'Sort Ascending', 'result.column.sortAsc', 'sortAsc'],
      ['sort-desc', 'Sort Descending', 'result.column.sortDesc', 'sortDesc'],
      ['clear-sort', 'Clear Sort', 'result.column.clearSort', 'clear']
    ]);
    // Copy Column Name is the cell menu's feature, so the debloater hides both.
    expect(rows[0]!.featureId).toBe('ctx.result.copyExtras');
    for (const row of rows.slice(0, 3)) row.onClick?.();
    expect(h.copyName).toHaveBeenCalledWith('name');
    expect(h.togglePin).toHaveBeenCalledWith('name');
    expect(h.fitWidth).toHaveBeenCalledWith('name');
    expect(headerMenu({ column: 'name', pinned: true, sort: null }, h)[1]!.items[0]!.label).toBe(
      'Unpin Column'
    );
  });

  it('sorts the loaded rows; the sort it has and a Clear Sort with no sort say why they are off', () => {
    const h = handlers();
    const rowsOf = (sort: 'asc' | 'desc' | null) =>
      headerMenu({ column: 'name', pinned: false, sort }, h)[2]!.items;
    const unsorted = rowsOf(null);
    expect(unsorted.map((row) => row.disabled)).toEqual([undefined, undefined, true]);
    expect(unsorted[2]!.disabledReason).toBe(NOT_SORTED_TEXT);
    unsorted[0]!.onClick?.();
    unsorted[1]!.onClick?.();
    unsorted[2]!.onClick?.();
    expect(h.sort.mock.calls).toEqual([
      ['name', 'asc'],
      ['name', 'desc']
    ]);
    const ascending = rowsOf('asc');
    expect(ascending[0]).toMatchObject({
      disabled: true,
      disabledReason: 'The loaded rows are sorted ascending by this column'
    });
    ascending[2]!.onClick?.();
    expect(h.sort).toHaveBeenLastCalledWith('name', null);
    expect(rowsOf('desc')[1]).toMatchObject({
      disabled: true,
      disabledReason: 'The loaded rows are sorted descending by this column'
    });
  });

  it('a menu of a result that is gone runs nothing', () => {
    const h = handlers();
    const info = vi.fn();
    const rows = headerMenu({ column: 'name', pinned: false, sort: null }, h, {
      isLive: () => false,
      toast: { info }
    }).flatMap((section) => section.items);
    for (const row of rows) row.onClick?.();
    expect(h.copyName).not.toHaveBeenCalled();
    expect(h.sort).not.toHaveBeenCalled();
    expect(rows.every((row) => row.disabled)).toBe(true);
  });
});

describe('the view tab menu', () => {
  const target = (defaultView: string | null) => ({
    view: 'table',
    viewLabel: 'Table',
    defaultView
  });

  it('sets the default view, and resets it', () => {
    const setDefault = vi.fn();
    const [section] = viewTabMenu(target('tree'), setDefault);
    expect(section!.items.map((row) => [row.id, row.label, row.disabled])).toEqual([
      ['set-default', 'Set Table as default view', undefined],
      ['clear-default', 'Reset to auto-detect', undefined]
    ]);
    expect(section!.items[0]!.featureId).toBe('ctx.result.setDefaultView');
    section!.items[0]!.onClick?.();
    section!.items[1]!.onClick?.();
    expect(setDefault.mock.calls).toEqual([['table'], [null]]);
  });

  it('says why a row is off: the view is the default; no default is set', () => {
    const setDefault = vi.fn();
    const isDefault = viewTabMenu(target('table'), setDefault)[0]!.items[0]!;
    expect(isDefault).toMatchObject({
      label: 'Table is the default view',
      disabled: true,
      disabledReason: 'Table is the default view'
    });
    const reset = viewTabMenu(target(null), setDefault)[0]!.items[1]!;
    expect(reset).toMatchObject({ disabled: true, disabledReason: NO_DEFAULT_VIEW });
    reset.onClick?.();
    expect(setDefault).not.toHaveBeenCalled();
  });
});

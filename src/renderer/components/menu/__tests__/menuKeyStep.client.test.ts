import type { MenuItem } from '@renderer/components/menu/menu.types';
import { type MenuKeyState, menuKeyStep } from '@renderer/components/menu/menuKeyStep';
import { describe, expect, it } from 'vitest';

/**
 * What each key does in an open menu, as a table. Each row names the state, the key, whether the
 * key stops at the menu, and the one change the menu makes.
 */

const run = () => {};

const A: MenuItem = { id: 'a', label: 'A', onClick: run };
const OFF: MenuItem = { id: 'off', label: 'Off', disabled: true, onClick: run };
const C1: MenuItem = { id: 'c1', label: 'C1', onClick: run };
const C2: MenuItem = { id: 'c2', label: 'C2', disabled: true, onClick: run };
const PARENT: MenuItem = { id: 'p', label: 'P', children: [C1, C2] };
const SHUT: MenuItem = { id: 'shut', label: 'Shut', disabled: true, children: [C1] };
const BARE: MenuItem = { id: 'bare', label: 'Bare' };
const ROWS = [A, OFF, PARENT, SHUT, BARE];

/** The menu's rows, focus on `focused`; no submenu open. */
const onRow = (focused: number): MenuKeyState => ({
  open: true,
  rows: ROWS,
  focused,
  submenuId: null,
  submenuRows: [],
  submenuFocus: -1
});
/** The submenu of `PARENT` open by a hover: no row of it focused. */
const hovered: MenuKeyState = { ...onRow(2), submenuId: 'p', submenuRows: [C1, C2] };
/** The keyboard in the submenu of `PARENT`, on `index`. */
const inSubmenu = (index: number): MenuKeyState => ({ ...hovered, submenuFocus: index });

type Row = [string, MenuKeyState, string, boolean, object];

const TABLE: Row[] = [
  ['a closed menu', { ...onRow(0), open: false }, 'ArrowDown', false, { kind: 'none' }],
  ['any state', onRow(0), 'Tab', false, { kind: 'leave' }],
  ['a row', onRow(0), 'Escape', true, { kind: 'close-menu' }],
  ['a row', onRow(0), 'ArrowDown', true, { kind: 'focus-row', index: 1 }],
  ['the last row', onRow(4), 'ArrowDown', true, { kind: 'focus-row', index: 0 }],
  ['the first row', onRow(0), 'ArrowUp', true, { kind: 'focus-row', index: 4 }],
  ['a row', onRow(2), 'Home', true, { kind: 'focus-row', index: 0 }],
  ['a row', onRow(0), 'End', true, { kind: 'focus-row', index: 4 }],
  ['a parent', onRow(2), 'ArrowRight', true, { kind: 'open-submenu', item: PARENT }],
  ['a disabled parent', onRow(3), 'ArrowRight', false, { kind: 'none' }],
  ['a plain row', onRow(0), 'ArrowRight', false, { kind: 'none' }],
  ['a row', onRow(0), 'ArrowLeft', false, { kind: 'none' }],
  ['a row', onRow(0), 'Enter', true, { kind: 'activate', item: A }],
  ['a row', onRow(0), ' ', true, { kind: 'activate', item: A }],
  ['a disabled row', onRow(1), 'Enter', false, { kind: 'none' }],
  ['a row with no action', onRow(4), 'Enter', false, { kind: 'none' }],
  ['no focused row', onRow(-1), 'Enter', false, { kind: 'none' }],
  ['a parent', onRow(2), 'Enter', true, { kind: 'open-submenu', item: PARENT }],
  ['a disabled parent', onRow(3), 'Enter', true, { kind: 'none' }],
  ['a row', onRow(0), 'x', false, { kind: 'none' }],
  ['a hovered submenu', hovered, 'Escape', true, { kind: 'hide-submenu' }],
  ['a hovered submenu', hovered, 'ArrowLeft', true, { kind: 'hide-submenu' }],
  ['its open parent', hovered, 'Enter', true, { kind: 'hide-submenu' }],
  ['a hovered submenu', hovered, 'ArrowDown', true, { kind: 'focus-row', index: 3 }],
  ['a submenu row', inSubmenu(0), 'Escape', true, { kind: 'close-submenu' }],
  ['a submenu row', inSubmenu(0), 'ArrowLeft', true, { kind: 'close-submenu' }],
  ['a submenu row', inSubmenu(0), 'ArrowDown', true, { kind: 'focus-child', index: 1 }],
  ['a submenu row', inSubmenu(0), 'ArrowUp', true, { kind: 'focus-child', index: 1 }],
  ['a submenu row', inSubmenu(1), 'Home', true, { kind: 'focus-child', index: 0 }],
  ['a submenu row', inSubmenu(0), 'End', true, { kind: 'focus-child', index: 1 }],
  ['a submenu row', inSubmenu(0), 'Enter', true, { kind: 'activate', item: C1 }],
  ['a disabled submenu row', inSubmenu(1), 'Enter', true, { kind: 'none' }],
  ['a submenu row', inSubmenu(0), 'ArrowRight', false, { kind: 'none' }],
  ['a submenu row', inSubmenu(0), 'Tab', false, { kind: 'leave' }]
];

describe('menuKeyStep', () => {
  it.each(TABLE)('in %s, row %#', (_where, state, key, stop, action) => {
    expect(menuKeyStep(key, state)).toEqual({ stop, action });
  });
});

/** The selection arithmetic both log lists share. */
import { signal } from '@kontsedal/olas-core';
import {
  clearListSelection,
  stepSelection
} from '@renderer/features/modals/system/logsModal/list/logsModal.selection';
import { describe, expect, it } from 'vitest';

const ROWS = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
const idOf = (row: { id: string }) => row.id;

describe('logsModal.selection — stepSelection', () => {
  it('selects the first row on ArrowDown and the last on ArrowUp with nothing selected', () => {
    const down = signal<string | null>(null);
    expect(stepSelection(ROWS, idOf, down, 1)).toBe(true);
    expect(down.value).toBe('a');
    const up = signal<string | null>(null);
    expect(stepSelection(ROWS, idOf, up, -1)).toBe(true);
    expect(up.value).toBe('c');
  });

  it('moves one row, and stays at either end with the key consumed', () => {
    const selected = signal<string | null>('b');
    stepSelection(ROWS, idOf, selected, 1);
    expect(selected.value).toBe('c');
    expect(stepSelection(ROWS, idOf, selected, 1)).toBe(true);
    expect(selected.value).toBe('c');
    selected.set('a');
    expect(stepSelection(ROWS, idOf, selected, -1)).toBe(true);
    expect(selected.value).toBe('a');
  });

  it('goes to the first row on ArrowDown from a row that is not on the page', () => {
    const selected = signal<string | null>('gone');
    stepSelection(ROWS, idOf, selected, 1);
    expect(selected.value).toBe('a');
    selected.set('gone');
    stepSelection(ROWS, idOf, selected, -1);
    expect(selected.value).toBe('gone');
  });

  it('consumes no key with no rows', () => {
    const selected = signal<string | null>(null);
    expect(stepSelection([], idOf, selected, 1)).toBe(false);
    expect(selected.value).toBe(null);
  });
});

describe('logsModal.selection — clearListSelection', () => {
  it('clears a selection, and consumes Escape only then', () => {
    const selected = signal<string | null>('b');
    expect(clearListSelection(ROWS, selected)).toBe(true);
    expect(selected.value).toBe(null);
    expect(clearListSelection(ROWS, selected)).toBe(false);
    selected.set('b');
    expect(clearListSelection([], selected)).toBe(false);
    expect(selected.value).toBe('b');
  });
});

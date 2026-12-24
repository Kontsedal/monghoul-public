import {
  buildDefaultFileName,
  delimitedFileOf,
  placeExportMenu,
  toServerFormat
} from '@renderer/results/components/exportResultDropdown/exportResultDropdown.helpers';
import { describe, expect, it } from 'vitest';

// A fixed clock so the timestamp is deterministic: 2026-08-06 09:07:05 local.
const NOW = new Date(2026, 7, 6, 9, 7, 5);
const TAB = String.fromCharCode(9);

describe('buildDefaultFileName', () => {
  it('sanitizes the tab title, appends the timestamp, and omits the extension', () => {
    // The extension is appended by `deps.dialog.saveFile`, so the base name has none.
    expect(buildDefaultFileName('My Query', 'loaded', NOW)).toBe('My-Query-20260806-090705');
  });

  it('adds the -all suffix for the "all" scope', () => {
    expect(buildDefaultFileName('My Query', 'all', NOW)).toBe('My-Query-all-20260806-090705');
  });

  it('falls back to "query-results" when the title is empty or absent', () => {
    expect(buildDefaultFileName('', 'loaded', NOW)).toBe('query-results-20260806-090705');
    expect(buildDefaultFileName(undefined, 'loaded', NOW)).toBe('query-results-20260806-090705');
    expect(buildDefaultFileName('   ', 'loaded', NOW)).toBe('query-results-20260806-090705');
  });

  it('replaces filesystem-illegal characters and collapses runs of dashes', () => {
    expect(buildDefaultFileName('a/b:c*?"<>|d', 'loaded', NOW)).toBe('a-b-c-d-20260806-090705');
  });

  it('trims leading/trailing dashes produced by sanitization', () => {
    expect(buildDefaultFileName('  /weird/  ', 'all', NOW)).toBe('weird-all-20260806-090705');
  });

  it('zero-pads month, day, hours, minutes and seconds', () => {
    const early = new Date(2026, 0, 2, 3, 4, 5); // 2026-01-02 03:04:05
    expect(buildDefaultFileName('x', 'loaded', early)).toBe('x-20260102-030405');
  });
});

describe('toServerFormat', () => {
  it('maps excel to xlsx and leaves json/csv unchanged', () => {
    expect(toServerFormat('excel')).toBe('xlsx');
    expect(toServerFormat('json')).toBe('json');
    expect(toServerFormat('csv')).toBe('csv');
    expect(toServerFormat('tsv')).toBe('tsv');
  });
});

describe('delimitedFileOf', () => {
  it('writes TSV as CSV with a tab, and leaves the other formats alone', () => {
    expect(delimitedFileOf('tsv')).toEqual({ format: 'csv', csvDelimiter: TAB });
    expect(delimitedFileOf('csv')).toEqual({ format: 'csv' });
    expect(delimitedFileOf('json')).toEqual({ format: 'json' });
    expect(delimitedFileOf('excel')).toEqual({ format: 'xlsx' });
  });
});

describe('placeExportMenu', () => {
  const VIEWPORT = { width: 1200, height: 670 };

  it('opens below the trigger when the menu fits, 6px under it and flush with its right edge', () => {
    const anchor = { top: 300, bottom: 322, right: 1100 };
    expect(placeExportMenu(anchor, 200, VIEWPORT)).toEqual({
      top: 328,
      right: 100,
      maxHeight: 334
    });
  });

  it('opens above the trigger when the room below cannot hold it and the room above is larger', () => {
    // A result header near the bottom of the window: the editor was dragged tall.
    const anchor = { top: 560, bottom: 582, right: 1100 };
    // Placed by `bottom`, so a longer scope line grows the menu upwards, never over the trigger.
    expect(placeExportMenu(anchor, 200, VIEWPORT)).toEqual({
      bottom: 116,
      right: 100,
      maxHeight: 546
    });
  });

  it('stays below when there is even less room above, and scrolls in the room it has', () => {
    const anchor = { top: 40, bottom: 62, right: 1100 };
    // 670 - 8 - 68: the menu stops 8px above the window's bottom edge, and its rows scroll.
    expect(placeExportMenu(anchor, 900, VIEWPORT)).toEqual({ top: 68, right: 100, maxHeight: 594 });
  });
});

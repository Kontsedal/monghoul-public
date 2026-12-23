/**
 * The TableView's column auto-fit, `columnAutoFit.tsx`.
 *
 * Two things are held down here:
 *
 * 1. **The mirror.** `cellRuns` claims to be the text `formatCellValue` renders. Every branch is
 *    checked against the rendered DOM, so a branch changed in one and not the other fails here
 *    instead of silently mis-fitting a column (measuring `Object{3}` for a cell that renders a
 *    120-char preview, for example).
 * 2. **The geometry.** With a fake measurer (a known width per character per px of font size) the
 *    fit is arithmetic: the widest cell's runs, the header's label plus its icons, the box model,
 *    the clamps.
 */

import { formatCellValue } from '@renderer/results/values/extendedJSONDisplay';
import {
  type AutoFitFonts,
  cellRuns,
  cellRunsText,
  computeAutoFitWidth,
  HEADER_DETAIL_ATTR,
  isNumericCellValue,
  isNumericColumn,
  MAX_AUTO_FIT_WIDTH,
  type Measurer,
  runsWidth
} from '@renderer/results/views/tableView/columnAutoFit';
import { MIN_COL_WIDTH } from '@renderer/results/views/tableView/tableView.types';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * One "font unit" per character per px of font size, so a width names the size it was
 * measured at: 10 characters at 12px = 120. The face is encoded in the font string, which the
 * per-face assertions read back out.
 */
const fakeMeasure: Measurer = (text, font) => {
  const sizePx = Number.parseFloat(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? '0');
  return text.length * sizePx;
};

const FONTS: AutoFitFonts = {
  cell: { family: 'Body', sizePx: 12, weight: '400', mediumWeight: '500' },
  xs: { family: 'Body', sizePx: 10, weight: '400', mediumWeight: '500' },
  mono: { family: 'Mono', sizePx: 10, weight: '400', mediumWeight: '500' },
  header: { family: 'Body', sizePx: 10, weight: '600' }
};

const fitWidth = (docs: Record<string, unknown>[], column = 'field'): number =>
  computeAutoFitWidth({ column, docs, isSmall: false, fonts: FONTS, measure: fakeMeasure });

/** The fallback box: 8px + 8px padding + a 1px border. */
const BOX = 17;

describe('cellRuns mirrors what a cell renders', () => {
  const VALUES: [string, unknown][] = [
    ['null', null],
    ['undefined', undefined],
    ['string', 'hello'],
    ['number', 42],
    ['boolean', true],
    ['objectId', { $oid: '507f1f77bcf86cd799439011' }],
    ['numberLong', { $numberLong: '9007199254740993' }],
    ['numberDecimal', { $numberDecimal: '1.5' }],
    ['numberInt', { $numberInt: '7' }],
    ['numberDouble', { $numberDouble: '3.5' }],
    ['legacy regex', { $regex: 'ab+c' }],
    ['regex', { $regularExpression: { pattern: 'ab+c', options: 'i' } }],
    ['binary', { $binary: { base64: 'AAAA', subType: '00' } }],
    ['timestamp', { $timestamp: { t: 1, i: 2 } }],
    ['minKey', { $minKey: 1 }],
    ['maxKey', { $maxKey: 1 }],
    ['unknown extended type', { $symbol: 'status' }],
    ['object', { name: 'Alice', age: 30 }],
    ['array', [1, 'two', { three: 3 }]],
    ['empty object', {}],
    ['empty array', []],
    ['deep object', { a: { b: { c: [1, 2, 3] } }, d: 'e'.repeat(200) }],
    ['date', { $date: '2024-01-01T00:00:00.000Z' }],
    ['date as $numberLong', { $date: { $numberLong: '1704067200000' } }]
  ];

  // The rendered date carries its relative suffix in a span with a `margin-left`, so the
  // rendered text has no space where the runs have none either — compare with whitespace
  // collapsed away, which still catches a whole run appearing or vanishing.
  const squash = (value: string): string => value.replace(/\s+/g, '');

  for (const [label, value] of VALUES) {
    it(`matches formatCellValue for ${label}`, () => {
      const rendered = render(<div>{formatCellValue(value)}</div>).container.textContent ?? '';
      expect(squash(cellRunsText(value))).toBe(squash(rendered));
    });
  }

  it('measures an object cell by its rendered preview, not by a key count', () => {
    // The bug this module exists for: `Object{2}` is 10 characters; the preview is ~30.
    const runs = cellRuns({ name: 'Alice', age: 30 });
    expect(cellRunsText({ name: 'Alice', age: 30 })).toBe('{ name : "Alice", age : 30 }');
    expect(runs.every((run) => run.face === 'mono')).toBe(true);
  });

  it('keeps the cell face for the values the cell draws in it', () => {
    expect(cellRuns('hi')[0]!.face).toBe('cell');
    expect(cellRuns(7)[0]!.face).toBe('cell');
    expect(cellRuns({ $oid: 'a'.repeat(24) })[0]!.face).toBe('mono');
    expect(cellRuns({ $binary: { base64: '', subType: '00' } })[0]!.face).toBe('xs');
  });

  it('gives a date its smaller relative suffix as a second run', () => {
    const runs = cellRuns({ $date: '2024-01-01T00:00:00.000Z' });
    expect(runs).toHaveLength(2);
    expect(runs[1]!.scale).toBeLessThan(1);
    expect(runs[1]!.gapEm).toBeGreaterThan(0);
  });
});

describe('runsWidth', () => {
  it('measures each run in its own face', () => {
    // 4 chars of cell face (12px) + 4 chars of mono face (10px).
    const width = runsWidth(
      [
        { text: 'abcd', face: 'cell' },
        { text: 'wxyz', face: 'mono' }
      ],
      FONTS,
      fakeMeasure
    );
    expect(width).toBe(4 * 12 + 4 * 10);
  });

  it('scales a run and adds its leading gap', () => {
    const width = runsWidth(
      [{ text: 'ab', face: 'mono', scale: 0.5, gapEm: 1 }],
      FONTS,
      fakeMeasure
    );
    // 2 chars at 5px, plus a 1em gap of the run's own 5px size.
    expect(width).toBe(2 * 5 + 5);
  });

  it('passes the face weight and italics through to the font string', () => {
    const seen: string[] = [];
    runsWidth(
      [
        { text: 'a', face: 'cell' },
        { text: 'b', face: 'cell', medium: true, italic: true }
      ],
      FONTS,
      (text, font) => {
        seen.push(font);
        return text.length;
      }
    );
    expect(seen).toEqual(['400 12px Body', 'italic 500 12px Body']);
  });
});

describe('computeAutoFitWidth', () => {
  it('fits the widest cell in the column, plus the cell box', () => {
    // `"abcdefgh"` — 8 chars plus the two quotes the cell renders — at 12px.
    const docs = [{ field: 'ab' }, { field: 'abcdefgh' }, { field: 'abcd' }];
    expect(fitWidth(docs)).toBe(10 * 12 + BOX + 1);
  });

  it('fits the header label when the column is empty', () => {
    // The header is measured as typed, not uppercased, which would be wider.
    expect(fitWidth([], 'name')).toBe(Math.max(MIN_COL_WIDTH, 4 * 10 + BOX + 1));
  });

  it('takes the header over the cells when the header is wider', () => {
    const width = fitWidth([{ aLongHeaderName: 'x' }], 'aLongHeaderName');
    expect(width).toBe(15 * 10 + BOX + 1);
  });

  it('never returns less than the minimum or more than the maximum', () => {
    expect(fitWidth([{ field: '' }], 'f')).toBe(MIN_COL_WIDTH);
    expect(fitWidth([{ field: 'x'.repeat(4000) }])).toBe(MAX_AUTO_FIT_WIDTH);
  });

  it('reads the box model and the icon chrome off a mounted header cell', () => {
    // A header cell whose padding, border and pin icon are all non-default. `getComputedStyle`
    // under happy-dom reports back the inline styles, which is exactly what is being read.
    const header = document.createElement('div');
    header.style.cssText = 'padding:0 20px;border-right:2px solid #000;';
    const button = document.createElement('button');
    button.style.columnGap = '4px';
    const icon = document.createElement('svg');
    Object.defineProperty(icon, 'getBoundingClientRect', { value: () => ({ width: 10 }) });
    const label = document.createElement('span');
    button.append(icon, label);
    header.appendChild(button);
    document.body.appendChild(header);

    const width = computeAutoFitWidth({
      column: 'ab',
      docs: [],
      isSmall: false,
      fonts: FONTS,
      measure: fakeMeasure,
      headerEl: header
    });
    // label 2 chars at 10px + (icon 10px + 4px gap) + (20 + 20 padding + 2 border) + 1
    expect(width).toBe(2 * 10 + 14 + 42 + 1);
    header.remove();
  });

  it("leaves the header's detail out: a column fits its name, not its type", () => {
    const header = document.createElement('div');
    header.style.cssText = 'padding:0 20px;border-right:2px solid #000;';
    const button = document.createElement('button');
    button.style.columnGap = '4px';
    const label = document.createElement('span');
    // The type and the reference mark, 80px wide: they give way before the name.
    const detail = document.createElement('span');
    detail.setAttribute(HEADER_DETAIL_ATTR, '');
    Object.defineProperty(detail, 'getBoundingClientRect', { value: () => ({ width: 80 }) });
    button.append(label, detail);
    header.appendChild(button);
    document.body.appendChild(header);

    const width = computeAutoFitWidth({
      column: 'c0',
      docs: [],
      isSmall: false,
      fonts: FONTS,
      measure: fakeMeasure,
      headerEl: header,
      headerText: 'abc'
    });
    // The name 3 chars at 10px + (20 + 20 padding + 2 border) + 1; no 80px, no gap for it.
    expect(width).toBe(3 * 10 + 42 + 1);
    header.remove();
  });

  it('uses the small box when the table is small and nothing is mounted', () => {
    const wide = computeAutoFitWidth({
      column: 'aaaaaaaaaa',
      docs: [],
      isSmall: true,
      fonts: FONTS,
      measure: fakeMeasure
    });
    // 6px + 6px padding + a 1px border.
    expect(wide).toBe(10 * 10 + 13 + 1);
  });
});

describe('isNumericColumn', () => {
  /*
   * The rule is all-or-none, and the two obvious alternatives are both worse. Per-CELL alignment
   * makes a column where three rows of fifty hold strings look broken. A MAJORITY needs a
   * threshold, and any threshold is a number nobody can defend that silently decides how a
   * column reads.
   */
  it('right-aligns a column whose every value is numeric', () => {
    expect(isNumericColumn([1, 2, 3])).toBe(true);
    expect(
      isNumericColumn([{ $numberDecimal: '284.90' }, { $numberLong: '9007199254740993' }])
    ).toBe(true);
    expect(isNumericColumn([1, { $numberInt: '2' }, { $numberDouble: '3.5' }])).toBe(true);
  });

  it('ignores null and missing — a numeric field some documents lack is still numeric', () => {
    expect(isNumericColumn([1, null, 3])).toBe(true);
    expect(isNumericColumn([null, undefined, 42])).toBe(true);
  });

  it('leaves a genuinely mixed column alone', () => {
    // One string among the numbers is enough. Left-aligning it is the honest rendering.
    expect(isNumericColumn([1, 2, 'n/a'])).toBe(false);
    expect(isNumericColumn([1, { $oid: '66c8f1a2e4b0a9f3d1c40a01' }])).toBe(false);
    expect(isNumericColumn([1, true])).toBe(false);
    expect(isNumericColumn([1, { a: 1 }])).toBe(false);
    expect(isNumericColumn([1, [2, 3]])).toBe(false);
  });

  it('does not right-align numeric-looking STRINGS', () => {
    // A `"00123"` product code and a `"1.2.3"` version are strings the user chose to store as
    // strings; right-aligning them would make the table disagree with the type badge beside it.
    expect(isNumericColumn(['1', '2', '3'])).toBe(false);
    expect(isNumericColumn(['00123'])).toBe(false);
  });

  it('needs at least one number — an all-null column stays left', () => {
    expect(isNumericColumn([null, null])).toBe(false);
    expect(isNumericColumn([])).toBe(false);
  });
});

describe('tabular measurement', () => {
  /*
   * Tabular figures give every digit ONE advance — the widest the face has — so measuring a
   * number proportionally and then rendering it `tabular-nums` under-measures the column, and the
   * value the fit was computed for ellipsises. The fake measurer below is deliberately unequal
   * across digits, which is what makes the difference observable headless.
   */
  const fonts: AutoFitFonts = {
    cell: { family: 'F', sizePx: 12, weight: '400', mediumWeight: '500' },
    xs: { family: 'F', sizePx: 11, weight: '400', mediumWeight: '500' },
    mono: { family: 'M', sizePx: 12, weight: '400', mediumWeight: '500' },
    header: { family: 'F', sizePx: 10, weight: '600' }
  };
  /** `1` is narrow, every other digit is 10 — the shape real proportional figures have. */
  const measure: Measurer = (text) => [...text].reduce((sum, ch) => sum + (ch === '1' ? 4 : 10), 0);

  it('measures a numeric run against the widest digit, not its own', () => {
    // `111` proportionally is 12; tabular it is three times the widest digit, so 30.
    expect(runsWidth([{ text: '111', face: 'cell', tabular: true }], fonts, measure)).toBe(30);
    expect(runsWidth([{ text: '111', face: 'cell' }], fonts, measure)).toBe(12);
  });

  it('leaves non-digits inside the run at their own width', () => {
    // `1.1` → two widest digits (20) plus the dot's own 10.
    expect(runsWidth([{ text: '1.1', face: 'cell', tabular: true }], fonts, measure)).toBe(30);
  });

  it('marks the numeric cell runs tabular and nothing else', () => {
    expect(cellRuns(42)[0]?.tabular).toBe(true);
    expect(cellRuns({ $numberDecimal: '284.90' })[0]?.tabular).toBe(true);
    expect(cellRuns('42')[0]?.tabular).toBeUndefined();
    expect(cellRuns(true)[0]?.tabular).toBeUndefined();
    expect(cellRuns(null)[0]?.tabular).toBeUndefined();
  });

  it('accepts the four EJSON numeric wrappers and no other single-key object', () => {
    expect(isNumericCellValue({ $numberInt: '1' })).toBe(true);
    expect(isNumericCellValue({ $numberLong: '1' })).toBe(true);
    expect(isNumericCellValue({ $numberDouble: '1' })).toBe(true);
    expect(isNumericCellValue({ $numberDecimal: '1' })).toBe(true);
    expect(isNumericCellValue({ $oid: 'abc' })).toBe(false);
    expect(isNumericCellValue({ $date: 0 })).toBe(false);
    expect(isNumericCellValue({ count: 1 })).toBe(false);
  });
});

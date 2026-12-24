/**
 * Column auto-fit: the width that shows the widest cell without an ellipsis, mirroring
 * `formatCellValue` (`cellRuns`). `measure` is injected, since happy-dom has no text shaping.
 */

import {
  CELL_PREVIEW_BUDGET_CHARS,
  type InlineRun,
  inlineJSONRuns,
  isExtendedJSONType,
  regexLiteral
} from '@renderer/results/values/extendedJSONDisplay';
import { dateInput } from '@renderer/results/values/extendedJSONValues';
import { MIN_COL_WIDTH } from '@renderer/results/views/tableView/tableView.types';
import {
  dateDisplayParts,
  RELATIVE_SUFFIX_GAP_EM,
  RELATIVE_SUFFIX_SCALE
} from '@renderer/utils/dateDisplayFormat';

/** Never auto-fit wider than this — a 4KB string field would otherwise take the viewport. */
export const MAX_AUTO_FIT_WIDTH = 600;

/** Fallbacks matching `tableView.css` / `virtualRow.tsx`, for a column with no mounted cells. */
const FALLBACK_CELL_PADDING = 17; // 8px + 8px + 1px border-right
const FALLBACK_CELL_PADDING_SMALL = 13; // 6px + 6px + 1px
const FALLBACK_CELL_FONT_PX = 12;
const FALLBACK_CELL_FONT_PX_SMALL = 11;

/** One of the table's three type faces. A cell mixes them; a run never does. */
type Face = 'cell' | 'xs' | 'mono';

/** A styled slice of a cell's rendered text — what the measurer walks. */
export interface MeasureRun {
  text: string;
  face: Face;
  /** `font-medium` in the rendered span. */
  medium?: boolean;
  italic?: boolean;
  /** Font size relative to the face's own size (a date suffix, a truncation count). */
  scale?: number;
  /** Leading gap, in em of the run's own size. */
  gapEm?: number;
  /** Tabular figures: every digit takes the widest advance, so `runsWidth` measures by digit. */
  tabular?: boolean;
}

interface FaceMetrics {
  family: string;
  sizePx: number;
  weight: string;
  mediumWeight: string;
}

export interface AutoFitFonts {
  cell: FaceMetrics;
  xs: FaceMetrics;
  mono: FaceMetrics;
  /** The header label — `text-10 font-semibold`, or whatever the mounted header reports. */
  header: { family: string; sizePx: number; weight: string };
}

export type Measurer = (text: string, font: string) => number;

/** The CSS font shorthand for a run — the string `ctx.font` takes. */
function fontFor(run: MeasureRun, fonts: AutoFitFonts): { font: string; sizePx: number } {
  const face = fonts[run.face];
  const sizePx = face.sizePx * (run.scale ?? 1);
  const weight = run.medium ? face.mediumWeight : face.weight;
  return {
    font: `${run.italic ? 'italic ' : ''}${weight} ${sizePx}px ${face.family}`,
    sizePx
  };
}

/** An inline-preview run, re-tagged as a mono-face measure run. */
const fromInlineRun = (run: InlineRun): MeasureRun => ({
  text: run.text,
  face: 'mono',
  italic: run.italic,
  scale: run.scale,
  gapEm: run.gapEm
});

/** `formatDateNode`'s two spans: the date, and its smaller relative suffix. */
function dateRuns(val: unknown, face: Face): MeasureRun[] {
  const input = dateInput(val);
  if (input === null) return [{ text: String(val), face }];
  const { main, suffix } = dateDisplayParts(input);
  if (!suffix) return [{ text: main, face }];
  return [
    { text: main, face },
    { text: suffix, face, scale: RELATIVE_SUFFIX_SCALE, gapEm: RELATIVE_SUFFIX_GAP_EM }
  ];
}

/**
 * The runs a cell renders, mirroring `formatCellValue`. Change the two together.
 */
export function cellRuns(value: unknown): MeasureRun[] {
  if (value === null) return [{ text: 'null', face: 'cell', italic: true, medium: true }];
  if (value === undefined) return [{ text: '—', face: 'cell', italic: true, medium: true }];

  if (value && typeof value === 'object' && !Array.isArray(value) && isExtendedJSONType(value)) {
    const extValue = value as Record<string, unknown>;
    const key = Object.keys(extValue)[0]!;
    const val = extValue[key];
    switch (key) {
      case '$oid':
        return [{ text: `"${String(val)}"`, face: 'mono' }];
      case '$date':
        return dateRuns(val, 'mono');
      case '$numberLong':
      case '$numberDecimal':
      case '$numberInt':
      case '$numberDouble':
        return [{ text: String(val), face: 'cell', medium: true, tabular: true }];
      case '$regex':
        return [{ text: `/${typeof val === 'string' ? val : String(val)}/`, face: 'mono' }];
      case '$regularExpression':
        return [{ text: regexLiteral(val), face: 'mono' }];
      case '$binary':
        return [{ text: 'Binary', face: 'xs', italic: true, medium: true }];
      case '$timestamp':
        return [{ text: 'Timestamp', face: 'xs', italic: true, medium: true }];
      case '$minKey':
        return [{ text: 'MinKey', face: 'xs', medium: true }];
      case '$maxKey':
        return [{ text: 'MaxKey', face: 'xs', medium: true }];
      default:
        return [{ text: String(val), face: 'cell' }];
    }
  }

  if (value !== null && typeof value === 'object') {
    // Array or plain object — the syntax-highlighted preview, in the cell's budget.
    return inlineJSONRuns(value, CELL_PREVIEW_BUDGET_CHARS).map(fromInlineRun);
  }

  if (typeof value === 'string') return [{ text: `"${value}"`, face: 'cell' }];
  if (typeof value === 'number') return [{ text: String(value), face: 'cell', tabular: true }];
  if (typeof value === 'boolean') return [{ text: String(value), face: 'cell', medium: true }];
  return [{ text: String(value), face: 'cell' }];
}

/** The plain text a cell renders — the runs joined. Used by the mirror test. */
export const cellRunsText = (value: unknown): string =>
  cellRuns(value)
    .map((run) => run.text)
    .join('');

/** Width in CSS px; a tabular run measures each digit at the widest digit. */
export function runsWidth(runs: MeasureRun[], fonts: AutoFitFonts, measure: Measurer): number {
  let total = 0;
  for (const run of runs) {
    const { font, sizePx } = fontFor(run, fonts);
    total += run.tabular ? tabularWidth(run.text, font, measure) : measure(run.text, font);
    if (run.gapEm) total += sizePx * run.gapEm;
  }
  return total;
}

/** The widest of `0`-`9` in a face, which is the advance `tabular-nums` gives all ten. */
function widestDigit(font: string, measure: Measurer): number {
  let widest = 0;
  for (let d = 0; d < 10; d++) {
    const w = measure(String(d), font);
    if (w > widest) widest = w;
  }
  return widest;
}

function tabularWidth(text: string, font: string, measure: Measurer): number {
  const digitWidth = widestDigit(font, measure);
  let total = 0;
  for (const char of text) {
    total += char >= '0' && char <= '9' ? digitWidth : measure(char, font);
  }
  return total;
}

/** A number or one of EJSON's numeric wrappers; numeric strings stay strings. */
export function isNumericCellValue(value: unknown): boolean {
  if (typeof value === 'number') return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  const key = keys[0];
  return (
    key === '$numberInt' ||
    key === '$numberLong' ||
    key === '$numberDouble' ||
    key === '$numberDecimal'
  );
}

/** Right-aligned only when every present value is a number. */
export function isNumericColumn(values: readonly unknown[]): boolean {
  let sawNumber = false;
  for (const value of values) {
    if (value === null || value === undefined) continue;
    if (!isNumericCellValue(value)) return false;
    sawNumber = true;
  }
  return sawNumber;
}

/** `measureText` on a detached canvas; `null` without 2D canvas, and the caller skips the fit. */
export function createCanvasMeasurer(): Measurer | null {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return null;
  let currentFont = '';
  // Keyed font -> text -> width: a column of booleans, nulls or repeated ids measures the
  // same handful of strings thousands of times. Nested rather than one map under a joined
  // key, so no separator has to be picked that a font string or a cell value cannot contain.
  const cache = new Map<string, Map<string, number>>();
  let cached = 0;
  return (text, font) => {
    let perFont = cache.get(font);
    if (!perFont) {
      perFont = new Map();
      cache.set(font, perFont);
    }
    const hit = perFont.get(text);
    if (hit !== undefined) return hit;
    if (font !== currentFont) {
      ctx.font = font;
      currentFont = font;
    }
    const width = ctx.measureText(text).width;
    if (cached < 20_000) {
      perFont.set(text, width);
      cached++;
    }
    return width;
  };
}

const num = (value: string): number => Number.parseFloat(value) || 0;

/** The faces from probe elements removed in the same tick; a mounted header or cell wins. */
export function resolveAutoFitFonts(
  isSmall: boolean,
  headerEl?: HTMLElement | null,
  bodyCellEl?: Element | null
): AutoFitFonts {
  const mountedCellSize = bodyCellEl ? num(getComputedStyle(bodyCellEl).fontSize) : 0;
  const cellSizePx =
    mountedCellSize || (isSmall ? FALLBACK_CELL_FONT_PX_SMALL : FALLBACK_CELL_FONT_PX);
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText =
    'position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none;contain:strict;';
  host.style.fontSize = `${cellSizePx}px`;

  const probe = (className: string): HTMLElement => {
    const el = document.createElement('span');
    el.className = className;
    el.textContent = 'M';
    host.appendChild(el);
    return el;
  };
  const plain = probe('');
  const medium = probe('font-medium');
  const xs = probe('text-xs');
  const mono = probe('font-mono text-xs');
  const header = probe('text-10 font-semibold');
  document.body.appendChild(host);

  const plainStyle = getComputedStyle(plain);
  const mediumWeight = getComputedStyle(medium).fontWeight || '500';
  const xsStyle = getComputedStyle(xs);
  const monoStyle = getComputedStyle(mono);
  const headerStyle = getComputedStyle(headerEl?.querySelector('span') ?? header);

  const family = plainStyle.fontFamily || 'sans-serif';
  const weight = plainStyle.fontWeight || '400';
  const fonts: AutoFitFonts = {
    cell: { family, sizePx: num(plainStyle.fontSize) || cellSizePx, weight, mediumWeight },
    xs: { family, sizePx: num(xsStyle.fontSize) || 10, weight, mediumWeight },
    mono: {
      family: monoStyle.fontFamily || 'monospace',
      sizePx: num(monoStyle.fontSize) || 10,
      weight,
      mediumWeight
    },
    header: {
      family: headerStyle.fontFamily || family,
      sizePx: num(headerStyle.fontSize) || 10,
      weight: headerStyle.fontWeight || '600'
    }
  };
  host.remove();
  return fonts;
}

/** Horizontal space a cell spends on padding and borders, not on text. */
function boxWidth(el: Element | null, fallback: number): number {
  if (!el) return fallback;
  const style = getComputedStyle(el);
  return (
    num(style.paddingLeft) +
    num(style.paddingRight) +
    num(style.borderLeftWidth) +
    num(style.borderRightWidth)
  );
}

/** The header detail gives way first, so a fit leaves it out. */
export const HEADER_DETAIL_ATTR = 'data-header-detail';

/** The header's icons and gaps, read from the DOM. */
function headerChromeWidth(headerEl: HTMLElement | null): number {
  const button = headerEl?.querySelector('button');
  if (!button) return 0;
  const label = button.querySelector('span');
  const gap = num(getComputedStyle(button).columnGap);
  let chrome = 0;
  for (const child of Array.from(button.children)) {
    if (child === label || child.hasAttribute(HEADER_DETAIL_ATTR)) continue;
    chrome += child.getBoundingClientRect().width + gap;
  }
  return chrome;
}

export interface AutoFitInput {
  column: string;
  /** The documents the column shows — every one is measured, in the order given. */
  docs: Record<string, unknown>[];
  isSmall: boolean;
  fonts: AutoFitFonts;
  measure: Measurer;
  /** The mounted header cell for this column, for its box model and icon chrome. */
  headerEl?: HTMLElement | null;
  /** Any mounted body cell, for its box model. */
  bodyCellEl?: Element | null;
  /** What a cell draws; MongoDB's `cellRuns` when absent. */
  runsOf?: (value: unknown) => MeasureRun[];
  /** The header's text; the column key when absent (a SQL header names its column, not `c0`). */
  headerText?: string;
}

/** Clamped, and rounded up with a pixel spare: a sub-pixel overflow ellipsises. */
export function computeAutoFitWidth(input: AutoFitInput): number {
  const { column, docs, isSmall, fonts, measure, headerEl, bodyCellEl } = input;
  const runsOf = input.runsOf ?? cellRuns;

  const headerFont = `${fonts.header.weight} ${fonts.header.sizePx}px ${fonts.header.family}`;
  const headerBox = boxWidth(
    headerEl ?? null,
    isSmall ? FALLBACK_CELL_PADDING_SMALL : FALLBACK_CELL_PADDING
  );
  const headerNeed =
    measure(input.headerText ?? column, headerFont) +
    headerChromeWidth(headerEl ?? null) +
    headerBox;

  const cellBox = boxWidth(
    bodyCellEl ?? null,
    isSmall ? FALLBACK_CELL_PADDING_SMALL : FALLBACK_CELL_PADDING
  );
  let widestCell = 0;
  for (const doc of docs) {
    const width = runsWidth(runsOf(doc[column]), fonts, measure);
    if (width > widestCell) widestCell = width;
  }
  const cellNeed = docs.length > 0 ? widestCell + cellBox : 0;

  return Math.min(
    MAX_AUTO_FIT_WIDTH,
    Math.max(MIN_COL_WIDTH, Math.ceil(Math.max(headerNeed, cellNeed)) + 1)
  );
}

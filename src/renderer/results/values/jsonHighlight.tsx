import { dateInput, isExtendedJSONType } from '@renderer/results/values/extendedJSONValues';
import { getMongoTypeColorCSS } from '@renderer/theme';
import {
  dateDisplayParts,
  formatDateNode,
  RELATIVE_SUFFIX_GAP_EM,
  RELATIVE_SUFFIX_SCALE
} from '@renderer/utils/dateDisplayFormat';
import type React from 'react';

// Syntax-highlighted JSON in the two shapes a result needs: a truncated one-line preview for a
// table cell, and the multi-line block of a popover or expanded row. One module, because the
// preview is the multi-line renderer with a character budget and no newlines.
/**
 * The `/pattern/options` literal of an Extended JSON v2 regex (`{$regularExpression: {pattern,
 * options}}`, what real results carry; `$regex` is the legacy v1 spelling).
 */
export const regexLiteral = (val: unknown): string => {
  const rx = (val ?? {}) as { pattern?: string; options?: string };
  return `/${rx.pattern ?? ''}/${rx.options ?? ''}`;
};

/**
 * The preview budget a TABLE cell renders an object or array with. Exported because the
 * column auto-fit has to measure the same preview the cell draws — a budget changed here and
 * not there is a column fitted to the wrong string.
 */
export const CELL_PREVIEW_BUDGET_CHARS = 120;

const PUNCT_COLOR = 'var(--color-foreground-tertiary)';
const KEY_COLOR = 'var(--color-section-resultViewer-jsonKeyColor)';

/**
 * One styled run of an inline preview: the text exactly as it will be laid out, plus how it is
 * painted.
 *
 * The preview walk emits these instead of JSX because it has two consumers, not one:
 * `formatInlineJSON` renders them, and the table's column auto-fit
 * (`results/views/tableView/columnAutoFit.tsx`) measures them. Guessing the width from a
 * second, unrelated walk returns `Object{3}` for a cell rendering a 120-character preview, so
 * double-clicking an object column's resize handle fits it to ~60px and ellipsises every row. One
 * walk, two consumers, nothing to drift.
 */
export interface InlineRun {
  text: string;
  color?: string;
  italic?: boolean;
  /** Font size relative to the surrounding preview text (the `(n)` count, a date suffix). */
  scale?: number;
  /** Leading gap in em — a date's relative suffix is the only run that has one. */
  gapEm?: number;
}

const punctRun = (text: string): InlineRun => ({ text, color: PUNCT_COLOR });

/** The runs for an Extended JSON `$date`, mirroring `formatDateNode`'s two spans. */
const dateRuns = (val: unknown, color: string): InlineRun[] => {
  const input = dateInput(val);
  if (input === null) return [{ text: String(val), color }];
  const { main, suffix } = dateDisplayParts(input);
  if (!suffix) return [{ text: main, color }];
  return [
    { text: main, color },
    {
      text: suffix,
      color: 'var(--color-foreground-tertiary)',
      scale: RELATIVE_SUFFIX_SCALE,
      gapEm: RELATIVE_SUFFIX_GAP_EM
    }
  ];
};

/** Runs for a single value (no key) — used recursively by the preview. */
const inlineValue = (v: unknown, budget: { remaining: number }): InlineRun[] => {
  if (budget.remaining <= 0) return [];
  if (v === null) {
    budget.remaining -= 4;
    return [{ text: 'null', color: getMongoTypeColorCSS('null'), italic: true }];
  }
  if (v === undefined) {
    budget.remaining -= 9;
    return [{ text: 'undefined', color: getMongoTypeColorCSS('undefined'), italic: true }];
  }
  if (typeof v === 'boolean') {
    const s = String(v);
    budget.remaining -= s.length;
    return [{ text: s, color: getMongoTypeColorCSS('boolean') }];
  }
  if (typeof v === 'number') {
    const s = String(v);
    budget.remaining -= s.length;
    return [{ text: s, color: getMongoTypeColorCSS('number') }];
  }
  if (typeof v === 'string') {
    const max = Math.min(v.length, budget.remaining - 2);
    if (max <= 0) return [];
    const truncated = v.length > max ? `${v.slice(0, max)}…` : v;
    budget.remaining -= truncated.length + 2;
    return [{ text: `"${truncated}"`, color: getMongoTypeColorCSS('string') }];
  }
  // Extended JSON types
  if (v && typeof v === 'object' && !Array.isArray(v) && isExtendedJSONType(v)) {
    const obj = v as Record<string, unknown>;
    const key = Object.keys(obj)[0]!;
    const val = obj[key];
    switch (key) {
      case '$oid': {
        const s = String(val);
        budget.remaining -= s.length + 2;
        return [{ text: `"${s}"`, color: getMongoTypeColorCSS('objectId') }];
      }
      case '$date': {
        const runs = dateRuns(val, getMongoTypeColorCSS('date'));
        // The budget spend is the joined text `formatDate` would have produced — one space
        // between the two runs, which the renderer draws as the suffix's `gapEm`.
        budget.remaining -= runs.reduce((n, r) => n + r.text.length, 0) + runs.length - 1;
        return runs;
      }
      case '$numberLong':
      case '$numberDecimal':
      case '$numberInt':
      case '$numberDouble': {
        const s = String(val);
        budget.remaining -= s.length;
        return [{ text: s, color: getMongoTypeColorCSS('number') }];
      }
      default: {
        const s = String(val ?? '');
        budget.remaining -= s.length;
        return [{ text: s, color: 'var(--color-foreground-secondary)' }];
      }
    }
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return inlineObject(v as Record<string, unknown>, budget);
  }
  if (Array.isArray(v)) {
    return inlineArray(v, budget);
  }
  const s = String(v);
  budget.remaining -= s.length;
  return [{ text: s }];
};

/** Runs for `{ key : val, key : val, … }` with syntax highlighting. */
const inlineObject = (obj: Record<string, unknown>, budget: { remaining: number }): InlineRun[] => {
  const entries = Object.entries(obj);
  if (entries.length === 0) {
    budget.remaining -= 4;
    return [punctRun('{}')];
  }
  budget.remaining -= 4; // braces + spaces
  const runs: InlineRun[] = [punctRun('{ ')];
  let truncated = false;
  for (let i = 0; i < entries.length; i++) {
    if (budget.remaining <= 3) {
      truncated = true;
      runs.push(punctRun('…'));
      break;
    }
    const [k, val] = entries[i]!;
    budget.remaining -= k.length + 4; // key + ": " + ", "
    if (i > 0) runs.push(punctRun(', '));
    const value = inlineValue(val, budget);
    runs.push({ text: k, color: KEY_COLOR }, punctRun(' : '));
    // A key the budget left no room after shows `…` for its value and ends the preview, not
    // `key : }`.
    if (value.length === 0) {
      truncated = true;
      runs.push(punctRun('…'));
      break;
    }
    runs.push(...value);
  }
  runs.push(punctRun(' }'));
  if (truncated) runs.push({ ...punctRun(` (${entries.length})`), scale: 0.9 });
  return runs;
};

/** Runs for `[ val, val, … ]` with syntax highlighting. */
const inlineArray = (arr: unknown[], budget: { remaining: number }): InlineRun[] => {
  if (arr.length === 0) {
    budget.remaining -= 2;
    return [punctRun('[]')];
  }
  budget.remaining -= 4; // brackets + spaces
  const runs: InlineRun[] = [punctRun('[ ')];
  let truncated = false;
  for (let i = 0; i < arr.length; i++) {
    if (budget.remaining <= 3) {
      truncated = true;
      runs.push(punctRun('…'));
      break;
    }
    budget.remaining -= 2; // ", "
    if (i > 0) runs.push(punctRun(', '));
    runs.push(...inlineValue(arr[i], budget));
  }
  runs.push(punctRun(' ]'));
  if (truncated) runs.push({ ...punctRun(` (${arr.length})`), scale: 0.9 });
  return runs;
};

/**
 * The runs of an inline preview of any value. `maxChars` is the approximate character
 * budget before truncation.
 */
export const inlineJSONRuns = (value: unknown, maxChars = 80): InlineRun[] => {
  const budget = { remaining: maxChars };
  if (Array.isArray(value)) return inlineArray(value, budget);
  if (value && typeof value === 'object')
    return inlineObject(value as Record<string, unknown>, budget);
  return inlineValue(value, budget);
};

const renderInlineRun = (run: InlineRun, key: string): React.JSX.Element => (
  <span
    key={key}
    style={{
      color: run.color,
      fontStyle: run.italic ? 'italic' : undefined,
      fontSize: run.scale ? `${run.scale}em` : undefined,
      marginLeft: run.gapEm ? `${run.gapEm}em` : undefined
    }}
  >
    {run.text}
  </span>
);

/**
 * Render an inline syntax-highlighted JSON preview of an object or array. `maxChars` is the
 * approximate character budget before truncation.
 */
export const formatInlineJSON = (value: unknown, maxChars = 80): React.ReactNode =>
  inlineJSONRuns(value, maxChars).map((run, i) => renderInlineRun(run, `r${i}`));

/** Render a single leaf value with color. */
const coloredLeaf = (v: unknown, key: number): React.ReactNode => {
  if (v === null)
    return (
      <span key={key} style={{ color: getMongoTypeColorCSS('null') }} className="italic">
        null
      </span>
    );
  if (v === undefined)
    return (
      <span key={key} style={{ color: getMongoTypeColorCSS('undefined') }} className="italic">
        undefined
      </span>
    );
  if (typeof v === 'boolean')
    return (
      <span key={key} style={{ color: getMongoTypeColorCSS('boolean') }}>
        {String(v)}
      </span>
    );
  if (typeof v === 'number')
    return (
      <span key={key} style={{ color: getMongoTypeColorCSS('number') }}>
        {v}
      </span>
    );
  if (typeof v === 'string')
    return (
      <span key={key} style={{ color: getMongoTypeColorCSS('string') }}>
        "{v}"
      </span>
    );
  if (v && typeof v === 'object' && !Array.isArray(v) && isExtendedJSONType(v)) {
    const obj = v as Record<string, unknown>;
    const k = Object.keys(obj)[0]!;
    const val = obj[k];
    switch (k) {
      case '$oid':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('objectId') }}>
            ObjectId("{String(val)}")
          </span>
        );
      case '$date':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('date') }}>
            ISODate("{resolveDateNode(val)}")
          </span>
        );
      case '$numberLong':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('number') }}>
            NumberLong("{String(val)}")
          </span>
        );
      case '$numberDecimal':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('number') }}>
            NumberDecimal("{String(val)}")
          </span>
        );
      case '$numberInt':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('number') }}>
            {String(val)}
          </span>
        );
      case '$numberDouble':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('number') }}>
            {String(val)}
          </span>
        );
      case '$regex':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('regexp') }}>
            /{String(val)}/
          </span>
        );
      case '$regularExpression':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('regexp') }}>
            {regexLiteral(val)}
          </span>
        );
      case '$binary':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('binary') }} className="italic">
            Binary(…)
          </span>
        );
      case '$timestamp': {
        const ts = val as { t?: number; i?: number };
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('timestamp') }}>
            Timestamp({ts.t}, {ts.i})
          </span>
        );
      }
      case '$minKey':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('minKey') }}>
            MinKey
          </span>
        );
      case '$maxKey':
        return (
          <span key={key} style={{ color: getMongoTypeColorCSS('maxKey') }}>
            MaxKey
          </span>
        );
      default:
        return (
          <span key={key} style={{ color: 'var(--color-foreground-secondary)' }}>
            {String(val)}
          </span>
        );
    }
  }
  return null; // non-leaf — handled by recursive calls
};

/** Recursively render syntax-highlighted, indented JSON lines. */
function renderJSONLines(
  value: unknown,
  indent: number,
  lines: React.ReactNode[],
  maxLines: number,
  trailing?: string
): void {
  if (lines.length >= maxLines) {
    if (lines.length === maxLines) {
      lines.push(
        <div key="trunc" style={{ paddingLeft: indent * 12 }}>
          <span style={{ color: PUNCT_COLOR }}>…</span>
        </div>
      );
    }
    return;
  }

  const pad = indent * 12;
  const punct = (s: string) => <span style={{ color: PUNCT_COLOR }}>{s}</span>;
  const keySpan = (k: string) => <span style={{ color: KEY_COLOR }}>"{k}"</span>;
  const trail = trailing || '';

  const leaf = coloredLeaf(value, lines.length);
  if (leaf) {
    lines.push(
      <div key={lines.length} style={{ paddingLeft: pad }}>
        {leaf}
        {trail && punct(trail)}
      </div>
    );
    return;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      lines.push(
        <div key={lines.length} style={{ paddingLeft: pad }}>
          {punct(`[]${trail}`)}
        </div>
      );
      return;
    }
    lines.push(
      <div key={lines.length} style={{ paddingLeft: pad }}>
        {punct('[')}
      </div>
    );
    for (let i = 0; i < value.length; i++) {
      if (lines.length >= maxLines) {
        renderJSONLines(null, indent + 1, lines, maxLines);
        return;
      }
      const comma = i < value.length - 1 ? ',' : '';
      const childLeaf = coloredLeaf(value[i], lines.length);
      if (childLeaf) {
        lines.push(
          <div key={lines.length} style={{ paddingLeft: (indent + 1) * 12 }}>
            {childLeaf}
            {comma && punct(comma)}
          </div>
        );
      } else {
        renderJSONLines(value[i], indent + 1, lines, maxLines, comma);
      }
    }
    if (lines.length < maxLines + 1) {
      lines.push(
        <div key={lines.length} style={{ paddingLeft: pad }}>
          {punct(`]${trail}`)}
        </div>
      );
    }
    return;
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
      lines.push(
        <div key={lines.length} style={{ paddingLeft: pad }}>
          {punct(`{}${trail}`)}
        </div>
      );
      return;
    }
    lines.push(
      <div key={lines.length} style={{ paddingLeft: pad }}>
        {punct('{')}
      </div>
    );
    for (let i = 0; i < entries.length; i++) {
      if (lines.length >= maxLines) {
        renderJSONLines(null, indent + 1, lines, maxLines);
        return;
      }
      const [k, v] = entries[i]!;
      const comma = i < entries.length - 1 ? ',' : '';
      const childLeaf = coloredLeaf(v, lines.length);
      if (childLeaf) {
        lines.push(
          <div key={lines.length} style={{ paddingLeft: (indent + 1) * 12 }}>
            {keySpan(k)}
            {punct(': ')}
            {childLeaf}
            {comma && punct(comma)}
          </div>
        );
      } else {
        // Complex child — render key on its own line, then the value
        lines.push(
          <div key={lines.length} style={{ paddingLeft: (indent + 1) * 12 }}>
            {keySpan(k)}
            {punct(': ')}
          </div>
        );
        renderJSONLines(v, indent + 1, lines, maxLines, comma);
      }
    }
    if (lines.length < maxLines + 1) {
      lines.push(
        <div key={lines.length} style={{ paddingLeft: pad }}>
          {punct(`}${trail}`)}
        </div>
      );
    }
  }
}

/** Render multi-line syntax-highlighted JSON for popovers and expanded views. */
export const SyntaxHighlightedJSON = ({
  value,
  maxLines = 20
}: {
  value: unknown;
  maxLines?: number;
}): React.JSX.Element => {
  const lines: React.ReactNode[] = [];
  renderJSONLines(value, 0, lines, maxLines);
  return <div className="font-mono text-[11px] leading-[1.5]">{lines}</div>;
};

// Normalize the inner value of `$date` (string | number | { $numberLong }) and render it honoring
// the user's date format setting. `dateRuns` above carries the same text for the inline preview,
// split into its two spans.
export const resolveDateNode = (val: unknown): React.ReactNode => {
  const input = dateInput(val);
  return input === null ? String(val) : formatDateNode(input);
};

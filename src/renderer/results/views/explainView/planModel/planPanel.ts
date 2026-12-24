/**
 * The step panel's numbers and conditions, pure: which rows a step gets, a value
 * split from its words, and a MongoDB condition printed in the shell's style.
 */
import { bsonWrapperCode } from '@renderer/results/values/documentCodegen';
import { stringLiteral } from '@shared/codeLiterals';
import type { PlanEngine, PlanNode } from '@shared/providers/plan/planModel';
import { approxMsText, countText, misestimatePanelText, ofText } from './planFormat';

/** A row of the panel: a label, a value, words under the value, and a share for its bar. */
export interface PanelRow {
  /**
   * The rows whose words a rule can be about: what a step read against what it kept,
   * and the estimate. A stable key, so a colour does not hang on a label's words.
   */
  key?: 'examined' | 'estimate';
  label: string;
  value: string;
  /** Words under the number, in sans: "46,050 examined for each one returned". */
  words?: string;
  /** The share of the plan the row's bar draws, 0 to 1. */
  share?: number;
}

/** The most numbers the panel shows before its sections. */
const KEY_MAX = 4;

/** A count of documents examined in words, for the line under the number. */
function examinedWords(read: number, returned: number | undefined): string | undefined {
  if (returned === undefined || read <= returned) return undefined;
  if (returned === 0) return 'none returned';
  const ratio = read / returned;
  return `${ratio >= 10 ? countText(ratio) : ratio.toFixed(1)} examined for each one returned`;
}

/** What kept a step's rows, from its conditions: `passed the filter`, else `kept`. */
function keptWordsOf(node: PlanNode): string {
  if (node.conditions.some((c) => c.role === 'filter')) return 'passed the filter';
  if (node.conditions.some((c) => c.label === 'Recheck condition')) return 'passed the recheck';
  if (node.conditions.some((c) => c.label === 'Join filter')) return 'passed the join filter';
  return 'kept';
}

/**
 * The two to four numbers that matter for a step: its measure with its share, what it
 * returned (and read, when it read more), the estimate beside a measured count, and its loops when
 * it ran more than one. A count of 0 or none gets no row, but a step that returned 0 does: that 0
 * is the point. MongoDB's are its documents and keys examined.
 */
export function keyRowsOf(node: PlanNode, engine?: PlanEngine, stopped = false): PanelRow[] {
  const m = node.metrics;
  // "~" in every place a number is seen, as the table and the bars; "about" only in words
  // read aloud or copied.
  const out: PanelRow[] = [];
  if (m.loops === 0) out.push({ label: 'Self time', value: 'never ran' });
  else if (m.selfMs !== undefined) {
    out.push({
      label: 'Self time',
      value: `${approxMsText(m.selfMs, node.approximate, engine === 'mongodb')} ms`,
      ...(m.share === undefined ? {} : { share: m.share })
    });
  } else if (m.costSelf !== undefined && m.costShare !== undefined) {
    out.push({ label: 'Self cost', value: countText(m.costSelf), share: m.costShare });
  } else if (m.granules) out.push({ label: 'Granules', value: ofText(m.granules) });
  if (engine === 'mongodb') {
    if (m.rowsActual !== undefined) out.push({ label: 'Returned', value: countText(m.rowsActual) });
    if (m.rowsRead) {
      const words = examinedWords(m.rowsRead, m.rowsActual);
      out.push({
        key: 'examined',
        label: 'Docs examined',
        value: countText(m.rowsRead),
        ...(words ? { words } : {})
      });
    }
    if (m.keysRead) out.push({ label: 'Keys examined', value: countText(m.keysRead) });
  } else if (m.rowsRead !== undefined && m.rowsActual !== undefined && m.rowsRead > m.rowsActual) {
    out.push({
      key: 'examined',
      label: 'Rows read',
      value: countText(m.rowsRead),
      // Say what kept them: the filter, the recheck, else "kept".
      words: `${countText(m.rowsActual)} ${keptWordsOf(node)}`
    });
  } else if (m.rowsActual !== undefined) {
    out.push({ label: 'Rows', value: countText(m.rowsActual) });
  }
  if (m.rowsEstimated !== undefined) {
    // A step under a Limit that stopped early: its estimate does not compare.
    const words =
      stopped && misestimatePanelText(m.rowsEstimated, m.rowsActual, m.misestimate)
        ? 'stopped early by a Limit'
        : misestimatePanelText(m.rowsEstimated, m.rowsActual, m.misestimate);
    out.push({
      key: 'estimate',
      label: 'Est. rows',
      value: countText(m.rowsEstimated),
      ...(words ? { words } : {})
    });
  }
  if ((m.loops ?? 0) > 1) out.push({ label: 'Loops', value: countText(m.loops as number) });
  return out.slice(0, KEY_MAX);
}

/** One token of a shell-printed value, by the colour it takes. */
export interface ShellToken {
  text: string;
  kind: 'key' | 'string' | 'number' | 'boolean' | 'null' | 'punct';
}

/** The characters of one line in the panel at 11 px mono: a longer value goes over lines. */
export const SHELL_LINE_CHARS = 44;

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/**
 * A value's tokens on one line: `{ status: { $eq: 'refunded' } }`. A BSON value the sidecar gives
 * as Extended JSON prints as its constructor, `new Date("…")`, so a copied condition keeps the
 * value's type in the query tab.
 */
function inlineTokens(value: unknown, out: ShellToken[]): void {
  const bson = bsonWrapperCode(value);
  if (bson !== undefined) out.push({ text: bson, kind: 'string' });
  else if (value === null) out.push({ text: 'null', kind: 'null' });
  else if (typeof value === 'string') out.push({ text: stringLiteral(value), kind: 'string' });
  else if (typeof value === 'number') out.push({ text: String(value), kind: 'number' });
  else if (typeof value === 'boolean') out.push({ text: String(value), kind: 'boolean' });
  else if (Array.isArray(value)) {
    out.push({ text: '[', kind: 'punct' });
    value.forEach((item, i) => {
      if (i > 0) out.push({ text: ', ', kind: 'punct' });
      inlineTokens(item, out);
    });
    out.push({ text: ']', kind: 'punct' });
  } else if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
      out.push({ text: '{}', kind: 'punct' });
      return;
    }
    out.push({ text: '{ ', kind: 'punct' });
    entries.forEach(([key, item], i) => {
      if (i > 0) out.push({ text: ', ', kind: 'punct' });
      out.push({ text: IDENTIFIER.test(key) ? key : stringLiteral(key), kind: 'key' });
      out.push({ text: ': ', kind: 'punct' });
      inlineTokens(item, out);
    });
    out.push({ text: ' }', kind: 'punct' });
  } else out.push({ text: String(value), kind: 'punct' });
}

const lengthOf = (tokens: readonly ShellToken[]) =>
  tokens.reduce((sum, token) => sum + token.text.length, 0);

/** A value's lines: one line when it fits, else an object or array over lines, two spaces deep. */
function linesOf(value: unknown, indent: string, lead: ShellToken[], tail: string): ShellToken[][] {
  const inline: ShellToken[] = [...lead];
  inlineTokens(value, inline);
  if (tail) inline.push({ text: tail, kind: 'punct' });
  const nested =
    value !== null && typeof value === 'object' && bsonWrapperCode(value) === undefined;
  if (!nested || lengthOf(inline) + indent.length <= SHELL_LINE_CHARS) {
    return [[{ text: indent, kind: 'punct' }, ...inline]];
  }
  const array = Array.isArray(value);
  const entries: Array<[string | null, unknown]> = array
    ? (value as unknown[]).map((item) => [null, item])
    : Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return [[{ text: indent, kind: 'punct' }, ...inline]];
  const inner = `${indent}  `;
  const lines: ShellToken[][] = [
    [{ text: indent, kind: 'punct' }, ...lead, { text: array ? '[' : '{', kind: 'punct' }]
  ];
  entries.forEach(([key, item], i) => {
    const comma = i < entries.length - 1 ? ',' : '';
    const keyLead: ShellToken[] =
      key === null
        ? []
        : [
            { text: IDENTIFIER.test(key) ? key : stringLiteral(key), kind: 'key' },
            { text: ': ', kind: 'punct' }
          ];
    lines.push(...linesOf(item, inner, keyLead, comma));
  });
  lines.push([{ text: `${indent}${array ? ']' : '}'}${tail}`, kind: 'punct' }]);
  return lines;
}

/**
 * A MongoDB condition in the shell's style, over lines when it is longer than one line of the
 * panel: `{ status: { $eq: 'refunded' } }`. A text that is no JSON gives undefined, and the panel
 * shows the text as the server gave it.
 */
export function shellLinesOf(text: string): ShellToken[][] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  return linesOf(value, '', [], '');
}

/** The text of shell lines, as Copy gives it. */
export const shellText = (lines: readonly ShellToken[][]): string =>
  lines.map((line) => line.map((token) => token.text).join('')).join('\n');

/** A command split around its first object argument: `db.c.createIndex(`, `{...}, {...}`, `)`. */
export interface CommandParts {
  head: string;
  arg: string;
  tail: string;
}

/**
 * The parts of a command whose call takes an object: the code block keeps the argument
 * whole on a line of its own when it fits one, so `{"status":1})` never stands alone after `({`.
 * Undefined for a text with no `({`, such as SQL.
 */
export function commandParts(text: string): CommandParts | undefined {
  const open = text.indexOf('({');
  const close = text.lastIndexOf(')');
  if (open < 0 || close <= open) return undefined;
  return {
    head: text.slice(0, open + 1),
    arg: text.slice(open + 1, close),
    tail: text.slice(close)
  };
}

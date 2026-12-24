/**
 * The colour roles of the plan view, pure. The view maps each role to a theme token; this
 * module says which role a step, a number or a name takes, from the model and the findings, so the
 * table, the Time view, the step panel and the readout share one source.
 *
 * Five roles and no more: heat (a step's own share of the plan), bad (a problem a rule found),
 * good (a good sign a rule found), identifiers (the names from the query) and neutral (the rest).
 * The bad and good roles come from the findings and the rules' own constants, never from a second
 * threshold, so a colour says what a finding says. Colour is never the only signal: the number, the
 * bar's length, the mark or the word stays.
 */
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { MISESTIMATE_FACTOR } from '@shared/providers/plan/planFindings.postgresql';
import type { PlanNode } from '@shared/providers/plan/planModel';

/** What the step colours read of a compare: the older plan's node of each shown node. */
interface CompareBefore {
  before: ReadonlyMap<string, PlanNode>;
}

import type { PlanReadoutItem, ReadoutKey } from './planFormat';
import type { PanelRow } from './planPanel';
import { type PlanMeasure, shareOf } from './planTable';

/** A step's heat by its own share of the plan: neutral, warm from 10%, hot from 50%. */
export type Heat = 'cool' | 'warm' | 'hot';

/** The share from which a step is warm. pgAdmin and depesz start their ramp at 10% too. */
export const WARM_SHARE = 0.1;
/** The share from which a step is hot: half the plan or more. */
export const HOT_SHARE = 0.5;

/** The heat of a share; no share is neutral. */
export function heatOf(share: number | undefined): Heat {
  if (share === undefined) return 'cool';
  return share >= HOT_SHARE ? 'hot' : share >= WARM_SHARE ? 'warm' : 'cool';
}

/** Role 2 or role 3. */
export type Tone = 'bad' | 'good';

/** The roles of one step. A role that is absent is neutral. */
export interface StepColors {
  heat: Heat;
  /** The step's name: a scan that read everything, or a step that wrote to disk, a rule found. */
  name?: 'bad';
  /** The examined count's ratio and the panel's words under it: a rule found the waste. */
  examined?: 'bad';
  /** A row misestimate a rule found: 1 from 10 times, 2 from 100 times. */
  misestimate?: 1 | 2;
  /** The step's measure beside the older plan's, while a compare is on. */
  change?: Tone;
}

/**
 * The rules whose warning tints the step's name: a scan that read the whole collection or table
 * with waste, and a sort, a hash or a group that wrote to disk.
 */
const NAME_RULES = new Set([
  'mg.collscan',
  'pg.filtered-scan',
  'sq.full-scan',
  'ch.key-not-used',
  'mg.disk-spill',
  'pg.spill'
]);

/** The rules whose warning is about what a step read against what it kept. */
const EXAMINED_RULES = new Set([
  'mg.collscan',
  'mg.low-efficiency',
  'pg.filtered-scan',
  'pg.index-then-filter'
]);

/**
 * A misestimate's second level: ten times the rule's own factor, so 100 times. The rule gives the
 * first level, and `pg.misestimate` fires from `MISESTIMATE_FACTOR`.
 */
export const MISESTIMATE_SECOND = MISESTIMATE_FACTOR * 10;

/**
 * The change of a compared number that takes a colour: the new value is 20% under or 25% over the
 * old one, the same ratio both ways. Under it, the colour would paint the noise of two runs.
 */
export const CHANGE_RATIO = 1.25;
/** A time also must move by 0.5 ms or more: a step of 0.14 ms that took 0.03 ms is noise. */
export const CHANGE_MIN_MS = 0.5;

/**
 * Good when a number that is better lower got lower past the threshold, bad when it got higher;
 * `undefined` for a change too small to colour. `unit` 'ms' adds the floor in milliseconds.
 */
export function changeToneOf(
  before: number | undefined,
  after: number | undefined,
  unit: 'ms' | 'count'
): Tone | undefined {
  if (before === undefined || after === undefined) return undefined;
  if (unit === 'ms' && Math.abs(after - before) < CHANGE_MIN_MS) return undefined;
  const low = Math.max(Math.min(before, after), Number.EPSILON);
  if (Math.max(before, after) / low < CHANGE_RATIO) return undefined;
  return after < before ? 'good' : 'bad';
}

/** A ratio of two numbers in words: `4.5×`, `12×`, and `over 999×` past three digits. */
const ratioWords = (ratio: number): string =>
  ratio >= 999.5 ? 'over 999×' : `${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}×`;

/** A value that is 0, or that the table prints as 0 (`0.00` ms): no ratio holds over it. */
const zeroOf = (value: number, unit: 'ms' | 'count') =>
  unit === 'ms' ? value < 0.005 : value === 0;

/**
 * A compared number's change in words, by `changeToneOf`'s own
 * thresholds: `4.5× faster` or `1.8× slower` for a time, `10× fewer` or `1.8× more` for a count,
 * and `about the same` under the thresholds.
 */
export function changeWordsOf(before: number, after: number, unit: 'ms' | 'count'): string {
  const tone = changeToneOf(before, after, unit);
  if (tone === undefined) return 'about the same';
  const ratio = Math.max(before, after) / Math.max(Math.min(before, after), Number.EPSILON);
  const words =
    unit === 'ms' ? (tone === 'good' ? 'faster' : 'slower') : tone === 'good' ? 'fewer' : 'more';
  // To or from 0 there is no ratio, only the direction the two values show.
  if (zeroOf(before, unit) || zeroOf(after, unit)) return words;
  return `${ratioWords(ratio)} ${words}`;
}

/** A step's measure in its column's unit, for a compare. */
function measureOf(node: PlanNode, measure: PlanMeasure): number | undefined {
  if (node.metrics.loops === 0) return undefined;
  if (measure === 'time') return node.metrics.selfMs;
  if (measure === 'cost') return node.metrics.costSelf;
  return undefined;
}

/** The roles of each step of `nodes`, by its id. */
export function stepColorsOf(
  nodes: readonly PlanNode[],
  findings: readonly PlanFinding[],
  compare: CompareBefore | null = null,
  measure: PlanMeasure = 'none'
): Map<string, StepColors> {
  const warnings = new Map<string, Set<string>>();
  for (const finding of findings) {
    if (finding.nodeId === undefined) continue;
    if (finding.type === 'warning') {
      const rules = warnings.get(finding.nodeId) ?? new Set<string>();
      rules.add(finding.ruleId);
      warnings.set(finding.nodeId, rules);
    }
  }
  // Heat is a neutral ramp, so the step that holds the time is hot in any plan. A red heat would
  // make a healthy two-step read a red row, and a grey 100% bar reads as cheap.
  const out = new Map<string, StepColors>();
  for (const node of nodes) {
    const rules = warnings.get(node.id);
    const fired = (set: ReadonlySet<string>) => [...(rules ?? [])].some((rule) => set.has(rule));
    // In a compare the change colours are the message: a red bar beside a green "better" number
    // says two things at once, so a compare has no heat.
    const colors: StepColors = { heat: compare ? 'cool' : heatOf(shareOf(node)) };
    if (fired(NAME_RULES)) colors.name = 'bad';
    if (fired(EXAMINED_RULES)) colors.examined = 'bad';
    const factor = node.metrics.misestimate?.factor;
    if (rules?.has('pg.misestimate') && factor !== undefined) {
      colors.misestimate = factor >= MISESTIMATE_SECOND ? 2 : 1;
    }
    const old = compare?.before.get(node.id);
    if (old && (measure === 'time' || measure === 'cost')) {
      const change = changeToneOf(
        measureOf(old, measure),
        measureOf(node, measure),
        measure === 'time' ? 'ms' : 'count'
      );
      if (change) colors.change = change;
    }
    out.set(node.id, colors);
  }
  return out;
}

/** The rules whose warning is about a readout number, by the number's key. */
export const READOUT_RULES: Record<ReadoutKey, ReadonlySet<string>> = {
  docsExamined: new Set(['mg.collscan', 'mg.low-efficiency', 'mg.lookup-scan']),
  rowsRead: new Set(['ch.read-ratio'])
};

/**
 * The role of a readout value: bad when a rule's warning is about it, else the change against the
 * older plan while a compare is on. The other values stay neutral.
 */
export function readoutToneOf(
  item: PlanReadoutItem,
  findings: readonly PlanFinding[]
): Tone | undefined {
  const rules = item.key ? READOUT_RULES[item.key] : undefined;
  if (rules && findings.some((f) => f.type === 'warning' && rules.has(f.ruleId))) return 'bad';
  if (item.amount === undefined || item.previousAmount === undefined) return undefined;
  return changeToneOf(item.previousAmount, item.amount, item.unit ?? 'count');
}

/** Whether a step panel row's words take the bad tone: the read words, or the misestimate words. */
export function panelWordsBad(row: PanelRow, colors: StepColors | undefined): boolean {
  if (row.key === 'estimate') return colors?.misestimate !== undefined;
  return row.key === 'examined' && colors?.examined !== undefined;
}

/** The verdict's role: bad with a problem, good with a good sign and no problem. */
export function verdictToneOf(findings: readonly PlanFinding[]): Tone | undefined {
  if (findings.some((finding) => finding.type === 'warning')) return 'bad';
  return findings.some((finding) => finding.type === 'success') ? 'good' : undefined;
}

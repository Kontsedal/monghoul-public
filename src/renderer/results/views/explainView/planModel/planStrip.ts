/**
 * The findings the plan view lists above the plan: the plan
 * model's own, from the engine's rules. Pure.
 */
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import type { PlanModel, PlanNode, PlanSummary } from '@shared/providers/plan/planModel';
import type { CompareVerdict } from './planCompare';
import { approxMsText, nodeTitle, shareText } from './planFormat';
import { isGroupId } from './planGroups';
import { type PlanMeasure, shareOf } from './planTable';

/** The order of a finding's type in the strip: a warning first. */
const TYPE_ORDER: Record<PlanFinding['type'], number> = { warning: 0, info: 1, success: 2 };

/**
 * The findings of a plan, from its engine's rules. A warning comes first, then the larger weight;
 * the sort keeps the given order for a tie.
 */
export function planFindingsOf(model: PlanModel): PlanFinding[] {
  return (model.findings ?? [])
    .map((finding, index) => ({ finding, index }))
    .sort(
      (a, b) =>
        TYPE_ORDER[a.finding.type] - TYPE_ORDER[b.finding.type] ||
        b.finding.weight - a.finding.weight ||
        a.index - b.index
    )
    .map(({ finding }) => finding);
}

/** How many findings the strip shows before "N more": the leading one. */
export const FINDINGS_SHOWN = 1;

/**
 * The words of the verdict: a verdict a
 * beginner can read. A `warning` is a problem. With none, "No problem found.", which the line puts
 * after the most-time sentence. A plan that ran nothing is a plan only, and its first note
 * follows on the same line.
 */
export function verdictOf(findings: readonly PlanFinding[], summary: PlanSummary): string {
  const problems = findings.filter((finding) => finding.type === 'warning').length;
  if (problems > 0) return problems === 1 ? '1 problem' : `${problems} problems`;
  // MongoDB's queryPlanner can run candidates for a trial: it says what it did not ask.
  if (summary.engine === 'mongodb' && summary.mode === 'estimate') {
    return 'Plan only: execution statistics were not requested.';
  }
  if (planOnly(summary)) return 'Plan only: nothing ran, so nothing is measured.';
  return 'No problem found.';
}

/** The plan ran nothing: an estimate, or any SQLite plan. */
const planOnly = (summary: PlanSummary) =>
  summary.mode === 'estimate' || summary.engine === 'sqlite';

/** The step that holds the most of the plan, as the verdict names it. */
export interface PlanMostStep {
  id: string;
  label: 'Most time' | 'Most cost';
  /** The step's name with its table and index: `Seq Scan on sales.orders`. */
  name: string;
  /** Its own time and share, `402 ms, 57%`, or its share of the cost, `61%`. */
  tail: string;
}

/**
 * The step with the largest own share of the plan, or undefined for a
 * plan of one measured step or with no measure, where the answer says nothing.
 */
export function mostStepOf(
  nodes: readonly PlanNode[],
  measure: PlanMeasure
): PlanMostStep | undefined {
  if (measure !== 'time' && measure !== 'cost') return undefined;
  // The plan's own steps: a made group sums small steps into one that never ran.
  const measured = nodes.filter((node) => !isGroupId(node.id) && (shareOf(node) ?? 0) > 0);
  if (measured.length < 2) return undefined;
  const top = measured.reduce((best, node) =>
    (shareOf(node) ?? 0) > (shareOf(best) ?? 0) ? node : best
  );
  const share = shareText(shareOf(top) ?? 0);
  const self = top.metrics.selfMs;
  return {
    id: top.id,
    label: measure === 'time' ? 'Most time' : 'Most cost',
    name: nodeTitle(top),
    tail:
      measure === 'time' && self !== undefined
        ? `${approxMsText(self, top.approximate)} ms, ${share}`
        : share
  };
}

const COUNT_WORDS: Record<PlanFinding['type'], [string, string]> = {
  warning: ['problem', 'problems'],
  info: ['note', 'notes'],
  success: ['good sign', 'good signs']
};

/**
 * What the findings control opens, in one count: `2 notes and 1 good sign`, or
 * `1 more problem` beside a problem the line shows. Empty when it opens nothing.
 */
function restWordsOf(rest: readonly PlanFinding[], shown: readonly PlanFinding[]): string {
  const parts = (['warning', 'info', 'success'] as const).flatMap((type) => {
    const n = rest.filter((finding) => finding.type === type).length;
    if (n === 0) return [];
    const [one, many] = COUNT_WORDS[type];
    const more = shown.some((finding) => finding.type === type) ? 'more ' : '';
    return [`${n} ${more}${n === 1 ? one : many}`];
  });
  if (parts.length < 2) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The verdict line: its words, what it names, what it shows and what its control opens. */
export interface PlanVerdict {
  lead: string;
  /** A problem: the warning tone. */
  bad: boolean;
  /** A compare's answer: better in the good tone, worse in the bad. */
  tone?: 'good' | 'bad';
  /** A compare's change of reads: "Index Scan on … replaced Seq Scan on …". */
  path?: string;
  /** No warning: the check mark. */
  check: boolean;
  /** The lead follows the most-time sentence: "Most time: …. No problem found." */
  leadLast?: boolean;
  /** The step with the most time or cost, when there is no warning. */
  most?: PlanMostStep;
  /** The findings on the line: the first problem, or with no most-time sentence the first. */
  shown: PlanFinding[];
  /** The findings behind the control, and the words of its one count. */
  rest: PlanFinding[];
  restWords: string;
}

/**
 * The verdict line: a problem first; with none, the
 * step with the most time, so the line answers where the time went, then "No problem found." A
 * good sign or a note does not take the line from that sentence: it waits behind the count. A plan
 * that ran nothing leads with "Plan only: …", then its most-cost step, or with none its first
 * finding on the same line, such as SQLite's full scan note.
 */
export function planVerdictOf(
  findings: readonly PlanFinding[],
  summary: PlanSummary,
  nodes: readonly PlanNode[],
  measure: PlanMeasure,
  compared?: CompareVerdict,
  /**
   * The good signs the access line's chips say, as `ruleId|nodeId`:
   * the line drops those, and only those, so the block names an index one time
   * and a note on the same step stays.
   */
  covered?: ReadonlySet<string>
): PlanVerdict {
  if (covered && covered.size > 0) {
    findings = findings.filter((f) => !covered.has(`${f.ruleId}|${f.nodeId}`));
  }
  const bad = findings.some((finding) => finding.type === 'warning');
  // A compare with no problem: the line answers the compare, not "No warning found".
  if (compared && !bad) {
    return {
      lead: compared.text,
      bad: false,
      check: false,
      ...(compared.tone ? { tone: compared.tone } : {}),
      ...(compared.path ? { path: compared.path } : {}),
      shown: [],
      rest: [...findings],
      restWords: restWordsOf(findings, [])
    };
  }
  const lead = verdictOf(findings, summary);
  const most = bad ? undefined : mostStepOf(nodes, measure);
  const shown = most ? [] : findings.slice(0, FINDINGS_SHOWN);
  const rest = findings.slice(shown.length);
  // A plan that ran something ends on its answer; a plan only says so first, then its most cost.
  const only = planOnly(summary);
  return {
    lead,
    bad,
    check: !bad && !only,
    ...(most ? { most, ...(only ? {} : { leadLast: true }) } : {}),
    shown,
    rest,
    restWords: restWordsOf(rest, shown)
  };
}

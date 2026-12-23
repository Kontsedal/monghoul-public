import { Button } from '@renderer/primitives/form/button';
import type { PlanViewController } from '@renderer/results/views/explainView/explainView.types';
import { accessCovered, accessOf } from '@renderer/results/views/explainView/planModel/planAccess';
import { compareVerdictOf } from '@renderer/results/views/explainView/planModel/planCompare';
import { nodeTitle } from '@renderer/results/views/explainView/planModel/planFormat';
import {
  type PlanMostStep,
  planVerdictOf
} from '@renderer/results/views/explainView/planModel/planStrip';
import { nodeById } from '@renderer/results/views/explainView/planModel/planTable';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { planModelNodes } from '@shared/providers/plan/planMath';
import type { PlanNode } from '@shared/providers/plan/planModel';
import { memo, useMemo } from 'react';
import { MdCheck, MdExpandMore, MdInfoOutline, MdWarningAmber } from 'react-icons/md';
import { PlanAccessLine } from './planAccessLine';

/** The words a screen reader says for a finding's mark. */
export const FINDING_WORD: Record<PlanFinding['type'], string> = {
  warning: 'Warning',
  info: 'Note',
  success: 'Good sign'
};

/**
 * A finding's mark: amber on a warning, the one alarm colour of the plan view. A note and a good
 * sign keep the neutral tones: green is a compare's "better" and a direct index chip's check
 * only. `decorative` hides it from a screen reader where text beside it already says the finding.
 */
export function FindingMark({
  type,
  size = 13,
  decorative = false
}: {
  type: PlanFinding['type'];
  size?: number;
  decorative?: boolean;
}) {
  const Icon = type === 'warning' ? MdWarningAmber : type === 'success' ? MdCheck : MdInfoOutline;
  return (
    <Icon
      size={size}
      className="shrink-0"
      {...(decorative
        ? { 'aria-hidden': true }
        : { role: 'img', 'aria-label': FINDING_WORD[type] })}
      style={{
        // A plan row the filter does not match sets `--plan-mark`.
        color:
          type === 'warning'
            ? 'var(--plan-mark, var(--color-warning))'
            : type === 'success'
              ? 'var(--plan-mark, var(--color-foreground-secondary))'
              : 'var(--plan-mark, var(--color-foreground-tertiary))'
      }}
    />
  );
}

/**
 * The verdict before the first finding: plain words, which wrap and are never cut short. A plan
 * with a problem says it in the warning tone. "No warning found" keeps the text colour:
 * its check mark is the one green of a healthy plan.
 */
const Verdict = ({
  text,
  bad,
  tone
}: {
  text: string;
  bad: boolean;
  /** A compare's answer: better in the good tone, worse in the bad. */
  tone?: 'good' | 'bad' | undefined;
}) => {
  const shown = bad ? 'bad' : tone;
  // "1 problem" is in the text colour, semibold: the triangle before the finding is its one amber
  // on the line. A compare's answer keeps its tone.
  return (
    <span
      className={`min-w-0 break-words text-12 ${bad ? 'font-semibold' : 'font-medium'}`}
      style={{
        color:
          !bad && shown === 'good'
            ? 'var(--plan-good)'
            : !bad && shown === 'bad'
              ? 'var(--plan-bad)'
              : 'var(--color-foreground)'
      }}
      data-testid="plan-verdict"
      data-tone={shown}
    >
      {text}
    </span>
  );
};

/** Whether `text` holds `word` as a whole word: the alias `o` is not in `of`. */
function namesWord(text: string, word: string): boolean {
  const at = (i: number) => text.charAt(i);
  const inWord = (c: string) => /[\w.]/.test(c);
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) {
    if (!inWord(at(i - 1)) && !inWord(at(i + word.length))) return true;
  }
  return false;
}

/**
 * One finding: the mark, the title in the neutral colour, the step it names, and Show step
 * near it. The title wraps, so a narrow plan box never cuts it. The full text and
 * any statement live in the step panel.
 */
function FindingParts({
  finding,
  node,
  onShow,
  open
}: {
  finding: PlanFinding;
  node: PlanNode | undefined;
  onShow: (finding: PlanFinding) => void;
  /** The step's panel is open already, so Show step would do nothing. */
  open: boolean;
}) {
  // The step's name, unless the title already names it: `Seq Scan on sales.orders` needs no
  // second copy beside it.
  const named =
    node !== undefined &&
    (namesWord(finding.title, node.kind) ||
      (node.relation !== undefined && namesWord(finding.title, node.relation)));
  const where = node && !named ? nodeTitle(node) : undefined;
  const title = where ? `${finding.title}: ${finding.text}` : finding.text;
  return (
    <>
      <span className="flex items-center gap-2 min-w-0" title={title}>
        <FindingMark type={finding.type} size={14} />
        <span className="min-w-0 break-words" style={{ color: 'var(--color-foreground)' }}>
          {finding.title}
        </span>
        {where && (
          <span
            className="min-w-0 break-all font-mono text-11"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            {where}
          </span>
        )}
      </span>
      {node && !open && (
        <Button
          variant="secondary"
          size="xs"
          className="shrink-0"
          onClick={() => onShow(finding)}
          aria-label={`Show step: ${finding.title}`}
          data-testid="plan-finding-show"
        >
          Show step
        </Button>
      )}
    </>
  );
}

/** A line of the list: one finding. */
const LINE = 'flex flex-wrap items-center gap-x-2 gap-y-1 min-h-7 min-w-0 text-12';

/**
 * The step with the most time: "Most time: $lookup, 402 ms, 57%." The
 * name is a button that selects the step and opens its panel. It is in the text colour, not a
 * colour of state: the sentence answers where the time went, and nothing here is a problem.
 */
function MostStep({ most, onSelect }: { most: PlanMostStep; onSelect: (id: string) => void }) {
  return (
    <span className="min-w-0 break-words" data-testid="plan-most">
      <span style={{ color: 'var(--color-foreground-secondary)' }}>{most.label}: </span>
      {/* The text colour, medium, with a solid underline in the secondary colour: the app's
          green link beside "No problem found." would read as praise. */}
      <Button
        variant="link"
        className="inline whitespace-normal break-words text-left text-foreground font-medium underline decoration-1 underline-offset-2 [text-decoration-color:var(--color-foreground-secondary)] enabled:hover:[text-decoration-color:var(--color-foreground)] focus-visible:[text-decoration-color:var(--color-foreground)]"
        onClick={() => onSelect(most.id)}
        data-testid="plan-most-step"
      >
        {most.name}
      </Button>
      <span style={{ color: 'var(--color-foreground)' }}>, {most.tail}.</span>
    </span>
  );
}

/**
 * The findings above the plan: one verdict line, then the list its control opens. The line is a
 * problem first; with none, the check mark, "No warning found."
 * and the step with the most time. The control says in one count what it opens.
 */
export const PlanFindingsStrip = memo(function PlanFindingsStrip({
  plan,
  roots,
  onShow,
  onShowStep
}: {
  plan: PlanViewController;
  roots: readonly PlanNode[];
  onShow: (finding: PlanFinding) => void;
  /** Select a step and open its panel: the most-time sentence's button. */
  onShowStep: (id: string) => void;
}) {
  const { findings, findingsOpen, selectedId, summary, columns } = plan;
  const nodes = useMemo(() => roots.flatMap(planModelNodes), [roots]);
  const compared = plan.compare ? compareVerdictOf(plan.compare) : undefined;
  // The access line answers "an index or a full scan" first; a good
  // sign it says leaves the verdict line, so the block names an index one time.
  const access = useMemo(
    () => accessOf(roots, findings, summary.engine),
    [roots, findings, summary.engine]
  );
  const verdict = planVerdictOf(
    findings,
    summary,
    nodes,
    columns.measure,
    compared,
    accessCovered(access)
  );
  // A green read's check already says the plan reads an index, so the verdict draws no second
  // check. The warning's triangle stays before its sentence.
  const green = access.some((a) => a.tone === 'good');
  const lineOf = (finding: PlanFinding) => (
    <FindingParts
      finding={finding}
      node={nodeById(roots, finding.nodeId ?? null)}
      onShow={onShow}
      open={finding.nodeId !== undefined && finding.nodeId === selectedId}
    />
  );
  const toggle =
    verdict.rest.length > 0 ? (
      <Button
        variant="ghost"
        size="xs"
        className="shrink-0 ml-auto font-normal"
        onClick={plan.toggleFindings}
        aria-expanded={findingsOpen}
        data-testid="plan-findings-more"
      >
        {findingsOpen ? 'Fewer' : verdict.restWords}
        <MdExpandMore
          size={14}
          aria-hidden
          className={`transition-transform duration-150 motion-reduce:transition-none ${
            findingsOpen ? '-rotate-180' : ''
          }`}
        />
      </Button>
    ) : null;
  return (
    // Space, not a line, divides the verdict from the readout. The access line leads,
    // and the verdict sits close under it, so an amber read and its warning read as one message.
    <div className="@container px-3 pb-2 flex flex-col gap-1" data-testid="explain-insights">
      <PlanAccessLine access={access} onSelect={onShowStep} />
      <ul aria-label="Findings" className="flex flex-col">
        <li className={LINE} data-testid="plan-finding">
          {/* "Most time: …" first, the clean answer last. */}
          {verdict.leadLast && verdict.most && (
            <MostStep most={verdict.most} onSelect={onShowStep} />
          )}
          {verdict.check && !green && (
            <span className="flex shrink-0">
              <FindingMark type="success" size={14} decorative />
            </span>
          )}
          <Verdict text={verdict.lead} bad={verdict.bad} tone={verdict.tone} />
          {verdict.path && (
            <span
              className="min-w-0 break-words"
              style={{ color: 'var(--color-foreground)' }}
              data-testid="plan-compare-path"
            >
              {verdict.path}
            </span>
          )}
          {verdict.most && !verdict.leadLast && (
            <MostStep most={verdict.most} onSelect={onShowStep} />
          )}
          {verdict.shown.map((finding) => (
            <span key={finding.ruleId + (finding.nodeId ?? '')} className="contents">
              {lineOf(finding)}
            </span>
          ))}
          {toggle}
        </li>
        {findingsOpen &&
          verdict.rest.map((finding) => (
            <li
              key={finding.ruleId + (finding.nodeId ?? '')}
              className={LINE}
              data-testid="plan-finding"
            >
              {lineOf(finding)}
            </li>
          ))}
      </ul>
    </div>
  );
});

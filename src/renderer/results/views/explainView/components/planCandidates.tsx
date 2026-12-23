import { Button } from '@renderer/primitives/form/button';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import type { PlanViewController } from '@renderer/results/views/explainView/explainView.types';
import { countText, msText } from '@renderer/results/views/explainView/planModel/planFormat';
import { visiblePlanRows } from '@renderer/results/views/explainView/planModel/planTable';
import type { PlanCandidate } from '@shared/providers/plan/planModel';
import { memo } from 'react';
import { MdTune } from 'react-icons/md';

const NO_CLOSED = new Set<string>();

/** The numbers of a candidate's trial, as one line: `0 returned · 202 docs examined · 202 keys`. */
function trialLine(candidate: PlanCandidate): string | undefined {
  const { trial } = candidate;
  if (!trial) return undefined;
  const parts: string[] = [];
  if (trial.rowsReturned !== undefined) parts.push(`${countText(trial.rowsReturned)} returned`);
  if (trial.rowsRead !== undefined) parts.push(`${countText(trial.rowsRead)} docs examined`);
  if (trial.keysRead !== undefined) parts.push(`${countText(trial.keysRead)} keys`);
  if (trial.executionMs !== undefined) parts.push(`${msText(trial.executionMs)} ms`);
  if (trial.score !== undefined) parts.push(`score ${trial.score.toFixed(4)}`);
  return parts.join(' · ');
}

/** A number cell: mono, tabular and right-aligned, as the plan table's. */
const NUMBER = 'pl-3 text-right font-mono text-11 tabular-nums whitespace-nowrap';
/** A heading cell: sans `text-12`, as the plan table's. */
const HEADING = 'h-7 font-normal text-12';

/**
 * One rejected plan as a small tree-table with the plan table's rules: 28px rows, the
 * step's name in sans and its collection and index in mono, the numbers right-aligned, and 12px
 * of indent a level. Its trial's numbers show when Compare candidates ran.
 */
function CandidateTable({ candidate, place }: { candidate: PlanCandidate; place: number }) {
  const rows = visiblePlanRows([candidate.root], NO_CLOSED, '');
  const measured = candidate.trial !== undefined;
  const line = trialLine(candidate);
  // Each shard plans by itself, so a sharded plan's candidate names its shard.
  const name = `Rejected plan ${place}${candidate.shard ? ` on ${candidate.shard}` : ''}`;
  return (
    <div className="flex flex-col gap-1 min-w-0" data-testid="plan-candidate">
      <p className="text-12 min-w-0" style={{ color: 'var(--color-foreground-secondary)' }}>
        <span className="font-medium" style={{ color: 'var(--color-foreground)' }}>
          {name}
        </span>
        {line ? <span className="font-mono text-11"> · {line}</span> : ''}
      </p>
      <table className="w-full border-collapse">
        <caption className="sr-only">{name}</caption>
        {measured && (
          <thead>
            <tr
              className="border-b"
              style={{
                color: 'var(--color-foreground-secondary)',
                borderColor: 'var(--color-border)'
              }}
            >
              <th scope="col" className={`${HEADING} text-left`}>
                Step
              </th>
              <th scope="col" className={`${HEADING} pl-3 text-right`}>
                Returned
              </th>
              <th scope="col" className={`${HEADING} pl-3 text-right`}>
                Examined
              </th>
              <th scope="col" className={`${HEADING} pl-3 text-right`}>
                Keys
              </th>
            </tr>
          </thead>
        )}
        <tbody>
          {rows.map((row) => {
            const { node } = row;
            const m = node.metrics;
            const title = [node.kind, node.relation, node.index].filter(Boolean).join(' ');
            return (
              <tr key={node.id} className="h-7" style={{ color: 'var(--color-foreground)' }}>
                {/* `max-w-0 w-full`: the name takes the room the numbers leave, and truncates. */}
                <td className="max-w-0 w-full">
                  <span
                    className="block truncate"
                    style={{ paddingLeft: `min(${row.depth * 0.75}rem, 45%)` }}
                    title={title}
                  >
                    <span className="text-12 font-medium">{node.kind}</span>
                    {node.relation && (
                      <span
                        className="font-mono text-11 ml-2"
                        style={{ color: 'var(--color-foreground-secondary)' }}
                      >
                        {node.relation}
                      </span>
                    )}
                    {node.index && (
                      <span
                        className="font-mono text-11 ml-2"
                        style={{ color: 'var(--color-foreground-secondary)' }}
                      >
                        {node.index}
                      </span>
                    )}
                  </span>
                </td>
                {measured && (
                  <>
                    <td className={NUMBER}>
                      {m.rowsActual === undefined ? '' : countText(m.rowsActual)}
                    </td>
                    <td className={NUMBER}>
                      {m.rowsRead === undefined ? '' : countText(m.rowsRead)}
                    </td>
                    <td className={NUMBER}>
                      {m.keysRead === undefined ? '' : countText(m.keysRead)}
                    </td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * MongoDB's rejected plans under the plan table: the planner's other candidates, each as
 * a small tree-table, and Compare candidates, which runs each one to give its trial's numbers.
 */
export const PlanCandidates = memo(function PlanCandidates({ plan }: { plan: PlanViewController }) {
  const { rejected, candidates } = plan;
  if (rejected.length === 0) return null;
  const count = rejected.length;
  // The explain ran every candidate already, or Compare candidates did: each has its trial.
  const trialled = rejected.some((candidate) => candidate.trial !== undefined);
  return (
    <div className="border-t" style={{ borderColor: 'var(--color-border)' }}>
      <Disclosure
        variant="inline"
        summary={`Rejected plans (${countText(count)})`}
        className="px-3 py-2"
        data-testid="plan-rejected"
      >
        <div className="flex flex-col gap-3 max-w-3xl">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-12 min-w-0" style={{ color: 'var(--color-foreground-secondary)' }}>
              {trialled
                ? `The planner ran each candidate for a short trial and picked the plan above. Each shows its trial's numbers.`
                : `The planner tried ${count === 1 ? 'one other plan' : `${countText(count)} other plans`} and picked the plan above.`}
            </p>
            {candidates?.canProfile && !trialled && (
              <Button
                variant="secondary"
                size="xs"
                onClick={candidates.profile}
                aria-label="Profile rejected plans"
              >
                <MdTune size={12} aria-hidden />
                Compare candidates
              </Button>
            )}
          </div>
          {candidates?.profiling && (
            <p
              className="text-12"
              role="status"
              style={{ color: 'var(--color-foreground-secondary)' }}
            >
              Running each candidate plan…
            </p>
          )}
          {rejected.map((candidate, i) => (
            <CandidateTable
              key={candidate.root.id + String(i)}
              candidate={candidate}
              place={i + 1}
            />
          ))}
        </div>
      </Disclosure>
    </div>
  );
});

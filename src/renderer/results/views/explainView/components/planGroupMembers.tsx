import { Button } from '@renderer/primitives/form/button';
import {
  countText,
  msText,
  nodeTitle,
  shareText
} from '@renderer/results/views/explainView/planModel/planFormat';
import { shareOf } from '@renderer/results/views/explainView/planModel/planTable';
import type { PlanNode } from '@shared/providers/plan/planModel';
import { PanelSection } from './planPanelSection';

const SECONDARY = { color: 'var(--color-foreground-secondary)' };

/**
 * The group's summary line: "28 partitions · 0.17 ms · 0 rows", from the group row's words and
 * its members' sums.
 */
export function groupSummaryOf(group: PlanNode, count: number): string {
  const m = group.metrics;
  return [
    group.relation?.replace(/ of .*$/, '') ?? `${countText(count)} steps`,
    m.selfMs === undefined ? undefined : `${msText(m.selfMs)} ms`,
    m.rowsActual === undefined ? undefined : `${countText(m.rowsActual)} rows`
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The members of a group row in its step panel: each member that returned rows with its own
 * time, share and rows, then the members with no rows in a closed section. The panel draws the
 * summary line under its head. A member's name selects it, which opens the group in the table.
 */
export function PlanGroupMembers({
  members,
  onSelect
}: {
  members: readonly PlanNode[];
  onSelect: (id: string) => void;
}) {
  const returned = members.filter((member) => (member.metrics.rowsActual ?? 1) > 0);
  const empty = members.filter((member) => (member.metrics.rowsActual ?? 1) === 0);
  return (
    <div className="flex flex-col gap-1 min-w-0" data-testid="plan-group-members">
      <MemberList members={returned} onSelect={onSelect} />
      {empty.length > 0 && (
        // A closed section as the panel's others, with its chevron, so it reads as a control.
        <PanelSection name="With no rows" count={empty.length} testId="plan-group-empty">
          <MemberList members={empty} onSelect={onSelect} />
        </PanelSection>
      )}
    </div>
  );
}

/** The members as rows: the name that selects the step, then its numbers. */
function MemberList({
  members,
  onSelect
}: {
  members: readonly PlanNode[];
  onSelect: (id: string) => void;
}) {
  if (members.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 min-w-0">
      {members.map((member) => {
        const m = member.metrics;
        const share = shareOf(member);
        const numbers = [
          m.selfMs === undefined ? undefined : `${msText(m.selfMs)} ms`,
          share === undefined ? undefined : shareText(share),
          m.rowsActual === undefined ? undefined : `${countText(m.rowsActual)} rows`
        ].filter(Boolean);
        return (
          <li key={member.id} className="flex flex-wrap items-baseline gap-x-3 min-w-0">
            <Button
              variant="link"
              className="text-foreground font-mono text-11 break-all text-left"
              onClick={() => onSelect(member.id)}
            >
              {nodeTitle(member)}
            </Button>
            <span className="font-mono text-11 tabular-nums whitespace-nowrap" style={SECONDARY}>
              {numbers.join(' · ')}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

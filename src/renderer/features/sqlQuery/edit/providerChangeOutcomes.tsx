/**
 * The list of a ClickHouse grid batch that ended in part, under the
 * outcome line over the grid. ClickHouse has no transactions, so each stage commits on its own:
 * the read after the last stage finds each change `applied`, `not applied`, or `unknown`, and the
 * list names each change's row with that status and the server's detail. The server's notices,
 * such as the race the check cannot close, follow the list.
 */
import type {
  ChangeOutcomeLine,
  PartialOutcome
} from '@renderer/features/sqlQuery/edit/providerQuery.review';
import type { SqlChangeStatus } from '@shared/providers/sql/sqlResult';
import type React from 'react';

/** Each status's word and colour token. */
const STATUS: Record<SqlChangeStatus, { label: string; color: string }> = {
  applied: { label: 'Applied', color: 'var(--color-success)' },
  'not-applied': { label: 'Not applied', color: 'var(--color-foreground-secondary)' },
  unknown: { label: 'Unknown', color: 'var(--color-warning)' }
};

const VERB: Record<ChangeOutcomeLine['kind'], string> = {
  update: 'Update',
  delete: 'Delete',
  insert: 'Insert'
};

/** How many changes have each status, as the list's head says it: `2 applied, 1 unknown`. */
function countsText(changes: readonly ChangeOutcomeLine[]): string {
  return (['applied', 'not-applied', 'unknown'] as const)
    .map((status) => {
      const n = changes.filter((change) => change.status === status).length;
      return n > 0 ? `${n} ${STATUS[status].label.toLowerCase()}` : '';
    })
    .filter(Boolean)
    .join(', ');
}

export function ChangeOutcomeList({ partial }: { partial: PartialOutcome }): React.JSX.Element {
  return (
    <div
      className="px-3 py-1 border-b text-10 shrink-0 flex flex-col gap-0.5 max-h-40 overflow-auto"
      style={{ borderColor: 'var(--color-border)', color: 'var(--color-foreground-secondary)' }}
      data-testid="apply-partial"
    >
      <span className="font-semibold" style={{ color: 'var(--color-foreground)' }}>
        Each change: {countsText(partial.changes)}
      </span>
      <ul className="m-0 p-0 list-none flex flex-col" aria-label="Each change">
        {partial.changes.map((change) => {
          const status = STATUS[change.status];
          return (
            <li
              key={change.changeIndex}
              className="flex items-baseline gap-2 min-w-0"
              data-testid={`apply-change ${change.changeIndex}`}
            >
              <span className="font-semibold shrink-0 w-20" style={{ color: status.color }}>
                {status.label}
              </span>
              <span className="shrink-0">{VERB[change.kind]}</span>
              <span className="font-mono truncate min-w-0" title={change.target}>
                {change.target}
              </span>
              {change.detail && (
                <span className="truncate min-w-0" title={change.detail}>
                  {change.detail}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {partial.notes.map((note) => (
        <span key={note} data-testid="apply-note">
          {note}
        </span>
      ))}
    </div>
  );
}

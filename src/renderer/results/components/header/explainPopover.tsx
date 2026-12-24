import { isFullScan } from '@shared/providers/postgresql/postgresqlPlan';
import type { ExplainStats } from '@shared/types';

/**
 * The plan's colour: MongoDB's two; a PostgreSQL plan's caution for a filtered scan, else neutral.
 * A PostgreSQL plan is the one with an estimate.
 */
function planColor(stats: ExplainStats): string {
  if (stats.estimate !== undefined || isFullScan(stats.planSummary)) {
    return stats.filteredScan ? 'var(--color-warning)' : 'var(--color-foreground-secondary)';
  }
  if (stats.planSummary === 'COLLSCAN') return 'var(--color-error)';
  return 'var(--color-success)';
}

export const ExplainPopover = ({ stats }: { stats: ExplainStats }) => {
  const { estimate, actual } = stats;

  return (
    <div style={{ minWidth: 160 }}>
      <div
        className="text-10 font-medium pb-1 mb-1.5 border-b"
        style={{ color: 'var(--color-foreground-secondary)', borderColor: 'var(--color-border)' }}
      >
        Execution plan
      </div>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-4">
          <span className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
            Plan
          </span>
          <span className="text-11 font-medium" style={{ color: planColor(stats) }}>
            {stats.planSummary}
          </span>
        </div>
        {stats.indexName && (
          <div className="flex items-center justify-between gap-4">
            <span className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
              Index
            </span>
            <span
              className="text-11 font-mono"
              style={{ color: 'var(--color-foreground-secondary)' }}
            >
              {stats.indexName}
            </span>
          </div>
        )}
        {/* A SQL plan: its estimate in place of counts, and with EXPLAIN ANALYZE
            the rows and the time it ran. Only the parts the server gave. */}
        {estimate && (actual || Object.keys(estimate).length > 0) && (
          <div
            className="pt-1 mt-0.5 border-t space-y-1"
            style={{ borderColor: 'var(--color-border)' }}
          >
            {(
              [
                ...(actual
                  ? ([
                      ['Returned', actual.rows.toLocaleString()],
                      ['Exec time', `${actual.timeMs.toLocaleString()} ms`]
                    ] as const)
                  : []),
                ...(estimate.rows !== undefined
                  ? ([['Est. rows', estimate.rows.toLocaleString()]] as const)
                  : []),
                ...(estimate.rowsToRead !== undefined
                  ? ([['Rows to read', estimate.rowsToRead.toLocaleString()]] as const)
                  : []),
                ...(estimate.rowsToChange !== undefined
                  ? ([['Rows to change', estimate.rowsToChange.toLocaleString()]] as const)
                  : []),
                ...(estimate.cost !== undefined
                  ? ([['Est. cost', estimate.cost.toLocaleString()]] as const)
                  : []),
                ...(estimate.marks !== undefined
                  ? ([['Est. granules', estimate.marks.toLocaleString()]] as const)
                  : [])
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-4">
                <span className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
                  {label}
                </span>
                <span
                  className="text-11 font-mono tabular-nums"
                  style={{ color: 'var(--color-foreground-secondary)' }}
                >
                  {value}
                </span>
              </div>
            ))}
          </div>
        )}
        <div
          hidden={estimate !== undefined}
          className="pt-1 mt-0.5 border-t space-y-1"
          style={{ borderColor: 'var(--color-border)' }}
        >
          <div className="flex items-center justify-between gap-4">
            <span className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
              Docs scanned
            </span>
            <span
              className="text-11 font-mono tabular-nums"
              style={{ color: 'var(--color-foreground-secondary)' }}
            >
              {stats.docsExamined.toLocaleString()}
            </span>
          </div>
          {stats.keysExamined > 0 && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
                Keys examined
              </span>
              <span
                className="text-11 font-mono tabular-nums"
                style={{ color: 'var(--color-foreground-secondary)' }}
              >
                {stats.keysExamined.toLocaleString()}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-4">
            <span className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
              Returned
            </span>
            <span
              className="text-11 font-mono tabular-nums"
              style={{ color: 'var(--color-foreground-secondary)' }}
            >
              {stats.nReturned.toLocaleString()}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

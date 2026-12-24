import { HoverPopover } from '@renderer/components/hoverPopover';
import { isFullScan, isIndexScan } from '@shared/providers/postgresql/postgresqlPlan';
import type { ExplainStats } from '@shared/types';
import { ExplainPopover } from './explainPopover';

/**
 * The badge's tone: MongoDB's alarm for COLLSCAN and success for IXSCAN; a PostgreSQL plan's
 * caution for a filtered scan, else neutral. A PostgreSQL plan has an estimate.
 */
function toneOf(stats: ExplainStats): string | null {
  if (stats.estimate !== undefined || isFullScan(stats.planSummary)) {
    return stats.filteredScan ? 'var(--color-warning)' : null;
  }
  if (stats.planSummary === 'COLLSCAN') return 'var(--color-error)';
  if (stats.planSummary === 'IXSCAN') return 'var(--color-success)';
  return null;
}

export const ScanBadge = ({ stats, isSmall }: { stats: ExplainStats; isSmall: boolean }) => {
  // A PostgreSQL plan's index scans take MongoDB's IXSCAN colour.
  const isIxScan = stats.planSummary === 'IXSCAN' || isIndexScan(stats.planSummary);
  const tone = toneOf(stats);

  const badge = (
    <span
      className={`inline-flex items-center min-w-0 font-medium rounded-full ${isSmall ? 'px-1 py-0 text-9' : 'px-1.5 py-0.5 text-10'}`}
      // The auto-explain grade, and the only part of it visible without opening a view. Not named
      // after the plan summary it prints, because that summary is what changes.
      data-testid="scan-badge"
      style={{
        maxWidth: isSmall ? 'min(100%, 100px)' : 'min(100%, 180px)',
        backgroundColor: `color-mix(in srgb, ${tone ?? 'var(--color-foreground-tertiary)'} 15%, transparent)`,
        color: tone ?? 'var(--color-foreground-secondary)'
      }}
    >
      {/* A long step name (ClickHouse's `ReadFromMergeTree`) cuts at a narrow width. */}
      <span className="truncate min-w-0" title={stats.planSummary}>
        {stats.planSummary}
      </span>
      {isIxScan && stats.indexName && !isSmall && (
        <span className="truncate" style={{ opacity: 0.7 }}>
          &nbsp;{stats.indexName}
        </span>
      )}
    </span>
  );

  return (
    <HoverPopover
      content={<ExplainPopover stats={stats} />}
      minWidth={180}
      triggerClassName="inline-flex min-w-0 max-w-full"
    >
      {badge}
    </HoverPopover>
  );
};

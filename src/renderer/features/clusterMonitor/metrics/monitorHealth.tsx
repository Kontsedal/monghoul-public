import type { HealthAlert } from '@renderer/features/clusterMonitor/monitorModel';
import { Badge } from '@renderer/primitives/display/badge';
import { memo, type RefObject, useLayoutEffect, useState } from 'react';

/**
 * The health panel: a headline, one chip per check, and the worst check's sentence with a link to
 * its card. A healthy chip has no colour, so a healthy server looks quiet (`guides/ui-guide.md`,
 * principle 2); only warn and critical take a colour, in the shared `Badge`. An `unknown` chip is a
 * section the role cannot read: a dashed edge, "Not available", and an all-well headline that says
 * "in what this role can read".
 */

const RANK: Record<HealthAlert['severity'], number> = { critical: 3, warn: 2, unknown: 1, ok: 0 };

/** The headline: "No issues detected", "1 warning", "2 critical, 1 warning". */
export function healthHeadline(alerts: readonly HealthAlert[]): string {
  const critical = alerts.filter((a) => a.severity === 'critical').length;
  const warn = alerts.filter((a) => a.severity === 'warn').length;
  if (critical === 0 && warn === 0) {
    return alerts.some((a) => a.severity === 'unknown' || a.partial)
      ? 'No issues detected in what this role can read'
      : 'No issues detected';
  }
  const parts: string[] = [];
  if (critical > 0) parts.push(`${critical} critical`);
  if (warn > 0) parts.push(`${warn} ${warn === 1 ? 'warning' : 'warnings'}`);
  return parts.join(', ');
}

/**
 * The check the panel explains: the worst one with a sentence, critical before warn before a
 * check that is not available (whose sentence says what to grant).
 */
export function worstAlert(alerts: readonly HealthAlert[]): HealthAlert | null {
  let worst: HealthAlert | null = null;
  for (const alert of alerts) {
    if (alert.severity === 'ok' || !alert.detail) continue;
    if (!worst || RANK[alert.severity] > RANK[worst.severity]) worst = alert;
  }
  return worst;
}

const TONE: Partial<Record<HealthAlert['severity'], string>> = {
  critical: 'var(--color-error)',
  warn: 'var(--color-warning)'
};

function Chip({ alert }: { alert: HealthAlert }) {
  if (alert.severity === 'warn' || alert.severity === 'critical') {
    return (
      <Badge
        size="sm"
        variant={alert.severity === 'critical' ? 'error' : 'warning'}
        title={alert.detail}
        testId="monitor-health-chip"
      >
        {alert.label} <span className="font-mono tabular-nums">{alert.value}</span>
      </Badge>
    );
  }
  if (alert.severity === 'unknown') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded border border-dashed px-2 py-0.5 text-xs whitespace-nowrap"
        style={{
          borderColor: 'var(--color-border-control)',
          color: 'var(--color-foreground-tertiary)'
        }}
        title={alert.detail}
        data-testid="monitor-health-chip"
      >
        {alert.label}: {alert.value}
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 text-xs whitespace-nowrap"
      data-testid="monitor-health-chip"
    >
      <span style={{ color: 'var(--color-foreground-tertiary)' }}>{alert.label}</span>{' '}
      <span className="font-mono tabular-nums" style={{ color: 'var(--color-foreground)' }}>
        {alert.value}
      </span>
    </span>
  );
}

/**
 * What the live region says: the headline and the worst check's name, never a value. A value
 * changes on every poll, and a live region over the whole panel would read the chips again each
 * time; this changes only when a check changes its severity or another check becomes the worst.
 */
export function healthAnnouncement(alerts: readonly HealthAlert[]): string {
  const worst = worstAlert(alerts);
  const headline = healthHeadline(alerts);
  return worst && worst.severity !== 'unknown' ? `${headline}: ${worst.label}` : headline;
}

export const HealthPanel = memo(function HealthPanel({
  alerts,
  onShowCard,
  root
}: {
  alerts: readonly HealthAlert[];
  /** Scrolls the card into view and moves focus to its heading. */
  onShowCard: (key: string) => void;
  /** The box the cards are in: Show is offered only for a card that is there. */
  root: RefObject<HTMLElement | null>;
}) {
  const worst = worstAlert(alerts);
  const target = worst?.card?.key ?? null;
  /*
   * A card can be missing while its chip warns: a ClickHouse replica delay comes from the fast
   * metrics, before the slow read that fills the Replicated Tables card lands. A Show that does
   * nothing is a dead control, so the link waits for the card. A layout effect runs after the
   * whole tree commits, so the cards below this panel are in the DOM when it looks.
   */
  const [hasTarget, setHasTarget] = useState(false);
  useLayoutEffect(() => {
    setHasTarget(
      target !== null && !!root.current?.querySelector(`[data-monitor-card="${target}"]`)
    );
  });
  if (alerts.length === 0) return null;
  const headline = healthHeadline(alerts);
  return (
    <section
      className="mb-4 rounded-lg border"
      style={{
        backgroundColor: 'var(--color-background-secondary)',
        borderColor: 'var(--color-border)'
      }}
      aria-label="Server health summary"
    >
      <span className="sr-only" role="status" data-testid="monitor-health-announcement">
        {healthAnnouncement(alerts)}
      </span>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2">
        <span
          className="text-xs font-semibold"
          style={{ color: (worst && TONE[worst.severity]) ?? 'var(--color-foreground)' }}
          data-testid="monitor-health-headline"
        >
          {headline}
        </span>
        {alerts.map((alert) => (
          <Chip key={alert.label} alert={alert} />
        ))}
      </div>
      {worst && (
        <div
          className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2 border-t"
          style={{ borderColor: 'var(--color-border)' }}
        >
          <span
            className="text-xs"
            style={{ color: 'var(--color-foreground-secondary)' }}
            data-testid="monitor-health-detail"
          >
            {worst.detail}
          </span>
          {worst.card && hasTarget && (
            <button
              type="button"
              className="text-xs underline underline-offset-2 cursor-pointer whitespace-nowrap"
              style={{ color: 'var(--color-foreground)' }}
              onClick={() => onShowCard(worst.card!.key)}
            >
              Show {worst.card.title}
            </button>
          )}
        </div>
      )}
    </section>
  );
});

/**
 * Scrolls the card of `key` into view inside `root` and moves focus to its heading. The cards
 * carry `data-monitor-card`; the heading is `tabIndex={-1}`, so focus lands without adding a tab
 * stop. A card that is not on screen (a section the engine does not draw) does nothing.
 */
export function revealCard(root: HTMLElement | null, key: string): void {
  const card = root?.querySelector<HTMLElement>(`[data-monitor-card="${key}"]`);
  if (!card) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  card.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  card.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true });
}

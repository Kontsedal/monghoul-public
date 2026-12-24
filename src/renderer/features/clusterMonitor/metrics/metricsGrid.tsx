import { toModelSamples } from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import type { ClusterMonitorController } from '@renderer/features/clusterMonitor/clusterMonitor.types';
import { memo, useMemo } from 'react';
import { BandTier } from './metricsGrid.band';
import { LeadTier } from './metricsGrid.lead';
import { MembersCard } from './metricsGrid.members';
import { LifetimeTotals } from './metricsGrid.totals';

/**
 * The metric grid, in three tiers, because the tab's thirty-eight numbers are of three kinds:
 * per-second rates, gauges and lifetime totals.
 *
 * - `LeadTier`: four cards, each with one `emphasis` row and a `ThresholdBar` where there is a real
 *   denominator.
 * - `BandTier`: five compact cards to scan.
 * - `LifetimeTotals`: folded, closed by default.
 *
 * The adapter's card spec says which cards, rows and words an engine has (MongoDB's reasons are in
 * `mongodb.monitorAdapter.ts`); these components say how a card looks. The first two tiers share
 * one column flow. A component of its own because a poll changes only this.
 */
export const MetricsGrid = memo(function MetricsGrid({ ctrl }: { ctrl: ClusterMonitorController }) {
  const { adapter, history, sparkTs, rateSparkTs, rates, cardContext, pickDatabase, healthAlerts } =
    ctrl;
  /* The sample of the tab's engine: MongoDB's `data`, or another engine's `snapshot`. */
  const wire = ctrl.data ?? ctrl.snapshot;
  /*
   * The card spec for this sample. The models come from `adapter.toModel`, which returns the
   * objects the controller already built for its rates.
   */
  const spec = useMemo(
    () =>
      wire
        ? adapter.cards({
            model: adapter.toModel(wire),
            samples: toModelSamples(history, adapter.toModel),
            sparkTs,
            rateSparkTs,
            rates,
            ...(cardContext ? { context: cardContext } : {})
          })
        : null,
    [adapter, wire, history, sparkTs, rateSparkTs, rates, cardContext]
  );
  /*
   * The cards a warn or critical chip points at. The worse tone wins when two chips point at one
   * card.
   */
  const tones = useMemo(() => {
    const out: Record<string, 'warn' | 'critical'> = {};
    for (const alert of healthAlerts) {
      if (!alert.card || (alert.severity !== 'warn' && alert.severity !== 'critical')) continue;
      if (out[alert.card.key] !== 'critical') out[alert.card.key] = alert.severity;
    }
    return out;
  }, [healthAlerts]);
  if (!spec) return null;

  /*
   * One spec for both tiers: each takes its own cards. A picker in a card (the database of the
   * table statistics) reaches the controller by the item's key.
   */
  const tier = {
    cards: spec.flow,
    tones,
    ...(pickDatabase
      ? {
          onPick: (key: string, value: string) => {
            if (key === 'database') pickDatabase(value);
          }
        }
      : {})
  };

  return (
    <div className="flex flex-col">
      {/*
        One column flow for all nine cards, with fewer columns than cards: a grid stretches a row
        to its tallest card, and N cards in N columns leaves the same holes. The lead cards still
        lead by their `emphasis` row, `ThresholdBar` and top-left order. `MetricCard` carries
        `break-inside-avoid` and `mb-4` (`gap` is between columns only). `MembersCard` sits outside
        because multicol has no column-span. `mb-4` on the flow too: multicol trims each column's
        trailing margin.
      */}
      <div className="columns-1 @min-[700px]:columns-2 @min-[1100px]:columns-3 @min-[1500px]:columns-4 gap-4 mb-4">
        <LeadTier {...tier} />
        <BandTier {...tier} />
      </div>
      <MembersCard members={spec.members} tone={tones['members']} />
      <LifetimeTotals totals={spec.totals} />
    </div>
  );
});

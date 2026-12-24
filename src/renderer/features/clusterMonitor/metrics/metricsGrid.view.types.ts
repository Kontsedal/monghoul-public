import type { MetricCardSpec } from '@renderer/features/clusterMonitor/monitorModel';

/**
 * What a tier of cards needs: the adapter's card spec for the sample. Each tier
 * renders the cards of its own `tier`, in spec order.
 *
 * The container computes the spec once and renders nothing without data, so the tiers take a
 * spec that exists rather than repeating the guard.
 */
export interface TierProps {
  cards: readonly MetricCardSpec[];
  /** A card's picker changed, by the picker item's key. */
  onPick?: (key: string, value: string) => void;
  /** The cards a warn or critical health chip points at, by card key. */
  tones?: Readonly<Record<string, 'warn' | 'critical'>>;
}

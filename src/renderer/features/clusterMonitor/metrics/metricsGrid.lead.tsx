import { memo } from 'react';
import { SpecCard } from './metricsGrid.card';
import type { TierProps } from './metricsGrid.view.types';

/**
 * The cards that lead: one `emphasis` row each, and a `ThresholdBar` wherever the card has a real
 * denominator. For MongoDB they are connections, operations, scan efficiency and the WiredTiger
 * cache; `mongodb.monitorAdapter.ts` says why those four.
 */
export const LeadTier = memo(function LeadTier({ cards, onPick, tones }: TierProps) {
  return (
    <>
      {cards
        .filter((card) => card.tier === 'lead')
        .map((card) => (
          <SpecCard key={card.key} card={card} onPick={onPick} tone={tones?.[card.key]} />
        ))}
    </>
  );
});

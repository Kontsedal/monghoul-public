import { memo } from 'react';
import { SpecCard } from './metricsGrid.card';
import type { TierProps } from './metricsGrid.view.types';

/**
 * The cards you scan rather than read. No card here claims an `emphasis` row.
 *
 * They share ONE column flow with the lead cards rather than having a row of their own: row
 * counts here run from two to six, and a tier laid out alone is only ever as short as its tallest
 * card. `metricsGrid.tsx` has the reasoning.
 * The members card is NOT here: it is full-width, and a column flow has no column-span, so the
 * container renders it after the band.
 */
export const BandTier = memo(function BandTier({ cards, onPick, tones }: TierProps) {
  return (
    <>
      {cards
        .filter((card) => card.tier === 'band')
        .map((card) => (
          <SpecCard key={card.key} card={card} onPick={onPick} tone={tones?.[card.key]} />
        ))}
    </>
  );
});

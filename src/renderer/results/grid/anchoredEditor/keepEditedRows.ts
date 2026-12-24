import { defaultRangeExtractor, type Range } from '@tanstack/react-virtual';

/**
 * The virtualizer's range with the edited rows in it: the row under edit, and the expanded
 * object's panel a node edit is in, stay drawn when they scroll out. So the anchor is there to
 * measure and to come back to, and the
 * layer hides while it is out of the clip.
 */
export function keepEditedRows(indexes: readonly number[]): (range: Range) => number[] {
  return (range) => {
    const drawn = defaultRangeExtractor(range);
    const missing = indexes.filter((i) => i >= 0 && i < range.count && !drawn.includes(i));
    if (missing.length === 0) return drawn;
    return [...drawn, ...missing].sort((a, b) => a - b);
  };
}

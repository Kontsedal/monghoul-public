import {
  formatDisplayValue,
  getExtendedJSONType
} from '@renderer/results/values/extendedJSONDisplay';
import { highlightNodeText } from '@renderer/results/views/highlightNode';
import { getMongoTypeColorCSS } from '@renderer/theme';
import type React from 'react';

// Presentational helpers for the tree row's key + value rendering, extracted
// from TreeView.view so the row component and the mega-view can share them
// without either importing from the other. Pure — no state, effects, or context.

const MARK_CLASS = 'tree-match-mark';

/**
 * Splits `text` on `search` (case-insensitive) and wraps each match in a
 * `.tree-match-mark` span (styled by the injected TREE_STYLES). Returns the
 * text unchanged when `search` is empty.
 */
export const HighlightText = ({
  text,
  search
}: {
  text: string;
  search: string;
}): React.JSX.Element => <>{highlightNodeText(text, search, MARK_CLASS)}</>;

/** Maps a value to its mongo-type color CSS variable (handles EJSON wrappers). */
export const getValueColor = (value: unknown): string => {
  if (value === null) return 'var(--color-mongo-type-null, var(--color-foreground-tertiary))';
  if (value === undefined)
    return 'var(--color-mongo-type-undefined, var(--color-foreground-tertiary))';
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const extType = getExtendedJSONType(value as Record<string, unknown>);
    if (extType) {
      const key = Object.keys(value as Record<string, unknown>)[0];
      const typeMap: Record<string, string> = {
        $oid: 'objectId',
        $date: 'date',
        $numberLong: 'number',
        $numberDecimal: 'number',
        $numberInt: 'number',
        $numberDouble: 'number',
        $regex: 'regexp',
        $binary: 'binary',
        $timestamp: 'timestamp',
        $minKey: 'minKey',
        $maxKey: 'maxKey',
        $symbol: 'symbol',
        $code: 'code',
        $ref: 'dbRef',
        $undefined: 'undefined'
      };
      return getMongoTypeColorCSS(typeMap[key!] ?? 'string');
    }
  }
  if (typeof value === 'string') return getMongoTypeColorCSS('string');
  if (typeof value === 'number') return getMongoTypeColorCSS('number');
  if (typeof value === 'boolean') return getMongoTypeColorCSS('boolean');
  return 'var(--color-foreground-secondary)';
};

/**
 * A leaf value, rendered exactly as without a search, with matches marked inside it. Rendering
 * `getRawValue(value)` flat would redraw every matched leaf (no quotes, a raw date, no italic
 * `null`, no inline preview). One rendering, `formatDisplayValue`, with marks added, so the row has
 * no second path (`tableHighlight.tsx` makes the same case).
 */
export const HighlightValue = ({
  value,
  search
}: {
  value: unknown;
  search: string;
}): React.JSX.Element => <>{highlightNodeText(formatDisplayValue(value), search, MARK_CLASS)}</>;

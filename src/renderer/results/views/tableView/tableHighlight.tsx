import { formatCellValue } from '@renderer/results/values/extendedJSONDisplay';
import { highlightNodeText } from '@renderer/results/views/highlightNode';
import type React from 'react';

// Search-match highlighters for the TableView, extracted from TableView.view.
// Pure: value + search string → JSX with matched substrings wrapped in the
// global `.tv-match-mark` class (defined in tableView.css, loaded by the view).

const MARK_CLASS = 'tv-match-mark';

export const HighlightText = ({
  text,
  search
}: {
  text: string;
  search: string;
}): React.JSX.Element => <>{highlightNodeText(text, search, MARK_CLASS)}</>;

/**
 * A cell value, rendered exactly as without a search, with matches marked inside it. Highlighting
 * the plain text (`getCellDisplayText`) would draw a different string (`Object{3}` instead of the
 * preview, a raw ISO date, no mono face or type colours), change the row's width and look, and
 * break the column auto-fit. Walking the rendered tree also marks matches inside inline previews;
 * see `results/views/highlightNode.tsx` for its limits.
 */
export const HighlightCellValue = ({
  value,
  search
}: {
  value: unknown;
  search: string;
}): React.JSX.Element => <>{highlightNodeText(formatCellValue(value), search, MARK_CLASS)}</>;

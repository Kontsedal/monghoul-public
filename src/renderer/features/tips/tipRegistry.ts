export type TipKey =
  | 'editor-first-open'
  | 'result-table-view'
  | 'result-tree-view'
  | 'aggregation-builder'
  | 'query-result-capped'
  | 'command-palette'
  | 'save-favorite'
  | 'first-connection'
  | 'chart-created'
  | 'fullscreen-mode'
  | 'split-panel'
  | 'zoom-hint'
  | 'run-statement';

export const TIP_MESSAGES: Record<TipKey, string> = {
  'editor-first-open':
    'We analyzed a sample of documents to enable field autocomplete. Right-click a collection \u2192 Analyze Schema for deeper coverage.',
  'result-table-view':
    'Drag column headers to reorder. Right-click to pin. Click to sort. Double-click a cell to edit values.',
  'result-tree-view':
    'Click fields to expand nested objects. Right-click for copy, edit, insert, and delete.',
  'aggregation-builder':
    'Try the quick-start templates below to build common pipelines in one click.',
  'query-result-capped':
    'Results were capped at the limit. Use the Load More bar above or add .limit() to your query.',
  'command-palette':
    'Search connections, databases, collections, and actions. Open tabs directly from here.',
  'save-favorite':
    'Saved as a favorite \u2014 find it in the Favorites section of the sidebar. Cmd+S updates it.',
  'first-connection':
    'Expand your connection to browse databases. Right-click collections for schema analysis, export, and more.',
  'chart-created':
    'Switch to Chart view to see your visualization. Export as PNG with the download button.',
  'fullscreen-mode':
    'In window fullscreen, press Escape to exit. In tab fullscreen, click the exit button.',
  'split-panel':
    'Drag tabs between panels or use the Command Palette (Cmd+K) to manage your layout.',
  'zoom-hint':
    'Interface too small or too big? Click the zoom percentage in the status bar, or use Ctrl+Plus/Ctrl+Minus, Ctrl+0 to reset, and Ctrl+Scroll anywhere.',
  'run-statement':
    'Run took the statement at the cursor. Select text to run only that part, or click the play button beside a statement.'
};

/**
 * Every tip key, derived from the message table rather than listed again.
 *
 * Exists for the first-run story, which needs tips ENABLED (that is the production default and
 * the story exists to show it) while guaranteeing the overlay cannot schedule. Pre-dismissing
 * every tip is the only way to get both without relying on the show timer outrunning the
 * screenshot. Derived, so a tip added later is covered by construction.
 */
export const ALL_TIP_KEYS = Object.keys(TIP_MESSAGES) as TipKey[];

/**
 * A tip with buttons (the offer to scan a database). It shows where a tip shows, under the
 * same Tips switch, one at a time and after the same delay, but it has its own words and its own
 * memory: the caller keeps what an answer means, and the dismissed tips are not touched.
 */
export interface ActionTip {
  message: string;
  /** A second, shorter line under the message. */
  detail?: string;
  /** The buttons, first one primary. A click closes the tip, then runs the action. */
  actions: readonly { label: string; run(): void }[];
  /** The close button. The tip's own timeout calls nothing. */
  onClose(): void;
}

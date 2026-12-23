/**
 * The stories `bun run visual:check` holds a pixel baseline for.
 *
 * ## Why this is a list rather than `--all`
 *
 * A baseline for every story is hundreds of committed PNGs that nobody reads, and a run long enough
 * that it stops being run. This set is the scenes where an unintended
 * appearance change would actually reach someone: the fifteen the website publishes, the result
 * views, two MongoDB plans, the four surfaces that carry the most layout (a drawer, a modal, a
 * tab strip, a palette), and the anchored editor's states.
 *
 * ## What may NOT go in
 *
 * **Anything whose content moves on its own.** A pixel gate is only as useful as it is quiet, and
 * one flaky entry teaches everybody to ignore a red run. Three families are excluded by name, and
 * each was checked rather than assumed:
 *
 * - `movingServerStatus()` advances per read, so `Marketing/Cluster Monitor`,
 *   `Marketing/Cluster Operations` and the `Tab Views` monitor scenes render different numbers
 *   every time (`.storybook/fixtures/monitoring.ts`).
 * - `PENDING_APPROVALS` derives `expiresAt` from `Date.now()`, on purpose, because the drawer
 *   filters out anything past it. `Marketing/Mcp Approval` therefore draws a live countdown
 *   (`.storybook/fixtures/activity.ts`).
 * - Relative times. The activity trail, the logs modal, the schema modal and the sidebar preview
 *   cards all render "3 minutes ago" from a fixed date, so their pixels drift with the calendar
 *   rather than with the code. That rules out `Marketing/Ai Access`, `Modals/Logs`,
 *   `Modals/Ai Activity` and `Marketing/Hover Preview`.
 * - A control whose state comes from a check that STARTS ON MOUNT: the app menu's update button
 *   reads "Check for Updates" before the answer arrives and "Check Again · Up to date" after, and
 *   a settle cannot decide which. It is masked rather than excluded, because it is one row of a
 *   drawer worth covering.
 *
 * Those scenes are not unwatched. `bun run shot` still photographs them and `bun run layout:check`
 * still measures them. They are only outside the PIXEL gate.
 *
 * ## Masks
 *
 * A masked element is hidden with `visibility: hidden` before the capture, so it keeps its space
 * and loses its pixels. `VERSION_MASK` is on every whole-app scene, because the status bar prints
 * `__APP_VERSION__` and a release would otherwise break every baseline at once while nothing about
 * the interface had changed.
 */

export type VisualEntry = {
  /** Storybook story id, as `bun run shot --list` prints it in brackets. */
  id: string;
  /**
   * Capture window, when `VIEWPORT` is the wrong one for this scene.
   *
   * A story is the whole app, and the app lays itself out against the window. `chart-grid` is
   * eight chart panels: at 1280x800 each panel is about 250x330, ECharts refuses to draw in it,
   * and every panel falls back to a `<>` placeholder over a row count. The baseline was then a
   * picture of eight empty boxes, which is the opposite of what a theme canary is for. The site
   * captures that story at 1680x1000 and this matches it.
   */
  viewport?: { width: number; height: number };
  /**
   * Fraction of pixels allowed to differ before the entry fails. Defaults to `DEFAULT_TOLERANCE`.
   *
   * Raise one only with a written reason. A tolerance wide enough to hide a moved control is a
   * gate that reports nothing.
   */
  tolerance?: number;
  /** Extra selectors to hide before capturing, beyond the version stamp. */
  mask?: string[];
  /**
   * A component scene (`Components/...`), not the whole app: it draws no status bar, so the version
   * stamp is not masked, and an entry with no `mask` of its own masks nothing.
   */
  component?: true;
};

/**
 * The version stamp in the status bar. Every whole-app scene draws it.
 *
 * `src/renderer/features/footer/components/appInfo/appInfo.view.tsx` carries the attribute and the
 * reason it exists.
 */
const VERSION_MASK = '[data-testid="footer-app-version"]';

/** The window every baseline is captured at. 1280x800 is the same laptop the video harness uses. */
export const VIEWPORT = { width: 1280, height: 800 } as const;

/**
 * Captured at 1, not 2.
 *
 * A 2x baseline is four times the bytes for the same answer. `bun run shot` writes 2x because the
 * website publishes those files; nothing publishes these, and they are compared rather than read.
 */
export const SCALE = 1;

/**
 * 0.05% of the window, which is about 512 pixels of 1,024,000.
 *
 * Chosen to be smaller than any change worth catching and larger than antialiasing noise. A moved
 * one-pixel border on a modal is several thousand pixels, and a re-shaded chart series is more.
 */
export const DEFAULT_TOLERANCE = 0.0005;

export const VISUAL_SET: VisualEntry[] = [
  // The scenes `monghoul.com` publishes. A regression here ships to the website.
  // The editor's caret blinks and its suggest list lands a pixel left or right from run to run, so
  // both are masked. The rest of the scene, the editor's text included, is compared.
  {
    id: 'marketing--hero',
    mask: ['.monaco-editor .suggest-widget', '.monaco-editor .cursors-layer']
  },
  { id: 'marketing--aggregation-builder' },
  { id: 'marketing--lookup-builder' },
  { id: 'marketing--table-view' },
  { id: 'marketing--tree-view' },
  { id: 'marketing--inline-edit' },
  { id: 'marketing--multi-panel' },
  { id: 'marketing--connection-dialog' },
  { id: 'marketing--ssh-tunnel' },
  { id: 'marketing--write-protection' },
  { id: 'marketing--connection-test-failed' },
  { id: 'marketing--zoom-control' },

  /*
   * The two chart scenes, which are the canary for the theme work.
   *
   * The 1.12.0 retone solved twelve chart series to equal contrast, and the defect it fixed had
   * shipped: a compensation table keyed on a hue OFFSET handed an indigo series a yellow's
   * lightness cut and produced 2.48:1. Nothing measured the rendered chart, and these two entries
   * are what would have.
   */
  { id: 'marketing--charts' },
  { id: 'marketing--chart-grid', viewport: { width: 1680, height: 1000 } },
  { id: 'marketing--theme-refine' },

  // The result views and two MongoDB plans in the shared plan view.
  { id: 'query-tab--json-view' },
  { id: 'query-tab--explain-indexed' },
  { id: 'query-tab--explain-collection-scan' },
  // The step panel under its row in the light theme: its sticky header was a dark band once.
  { id: 'query-tab--explain-collection-scan-light' },
  { id: 'query-tab--query-failed' },
  { id: 'query-tab--no-matches' },

  // The surfaces that carry the most layout.
  { id: 'modals--add-connection' },
  { id: 'modals--create-index' },
  { id: 'modals--document-diff' },
  { id: 'modals--hotkeys' },
  // The update check starts when the drawer opens, so the button reads "Check for Updates" or
  // "Check Again · Up to date" depending on which side of the answer the capture lands. Masked
  // rather than dropped: the rest of the drawer is worth a baseline.
  {
    id: 'drawers--app-menu',
    mask: ['[data-testid="app-menu-update-row"]', '[data-testid="app-menu-version"]']
  },
  { id: 'drawers--theme-editor' },
  { id: 'command-palette--default' },

  /*
   * The anchored editor's design scenes. `placeLayer` places them, so a change to a placement
   * rule shows here as a moved layer. `Calendar` is left out and the sheet masks its calendar:
   * the month grid marks today, so its pixels change with the date.
   */
  { id: 'components-anchored-editor--plain-value', component: true },
  { id: 'components-anchored-editor--plain-value-with-type', component: true },
  { id: 'components-anchored-editor--null-chosen', component: true },
  { id: 'components-anchored-editor--several-lines', component: true },
  { id: 'components-anchored-editor--refusal', component: true },
  { id: 'components-anchored-editor--enum-list', component: true },
  { id: 'components-anchored-editor--boolean-choice', component: true },
  { id: 'components-anchored-editor--mongo-number', component: true },
  { id: 'components-anchored-editor--last-row-above', component: true },
  { id: 'components-anchored-editor--right-edge', component: true },
  { id: 'components-anchored-editor--narrow-column', component: true },
  { id: 'components-anchored-editor--json-node', component: true },
  { id: 'components-anchored-editor--mongo-tree-node', component: true },
  { id: 'components-anchored-editor--narrow-panel', component: true },
  { id: 'components-anchored-editor--sheet', component: true, mask: ['.date-helper-calendar'] }
];

/** Every selector to hide for one entry. */
export function masksFor(entry: VisualEntry): string[] {
  return [...(entry.component ? [] : [VERSION_MASK]), ...(entry.mask ?? [])];
}

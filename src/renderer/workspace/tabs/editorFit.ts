/**
 * The editor's height when a query tab opens: the editor fits its code, at least four
 * lines and at most half of the tab, and the result gets the rest. A height the user dragged to
 * wins over the fit.
 */

/** Lines the editor keeps at least, so a short query still has room to grow. */
const EDITOR_FIT_MIN_LINES = 4;

/** The share of the tab the fitted editor takes at most. */
const EDITOR_FIT_MAX_SHARE = 0.5;

/** Room under the last line, so the caret is not on the edge. */
const EDITOR_FIT_PADDING_PX = 12;

/**
 * The editor's fitted height in pixels, or null when the tab has no height yet (a hidden tab).
 * `contentPx` is Monaco's content height, `lineHeightPx` its line height, `tabPx` the height the
 * editor and the result share.
 */
export function fitEditorPx(contentPx: number, lineHeightPx: number, tabPx: number): number | null {
  if (!(tabPx > 0) || !(lineHeightPx > 0)) return null;
  const min = EDITOR_FIT_MIN_LINES * lineHeightPx + EDITOR_FIT_PADDING_PX;
  const max = Math.floor(tabPx * EDITOR_FIT_MAX_SHARE);
  return Math.max(Math.min(contentPx + EDITOR_FIT_PADDING_PX, max), Math.min(min, max));
}

/** The panel API the fit needs (`react-resizable-panels`' panel handle). */
interface FitPanel {
  getSize(): { asPercentage: number; inPixels: number };
  resize(size: number | string): void;
}

/** Resizes `panel` to the fitted height; false when the tab has no height yet. */
export function fitEditorPanel(
  panel: FitPanel | null | undefined,
  contentPx: number,
  lineHeightPx: number
): boolean {
  if (!panel) return false;
  const { asPercentage, inPixels } = panel.getSize();
  if (!(asPercentage > 0)) return false;
  const px = fitEditorPx(contentPx, lineHeightPx, (inPixels * 100) / asPercentage);
  if (px === null) return false;
  panel.resize(`${px}px`);
  return true;
}

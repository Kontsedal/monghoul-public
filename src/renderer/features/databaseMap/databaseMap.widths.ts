/**
 * What the Database Map tab shows at a width (`.wiki/decisions/no-width-may-break-the-content.md`).
 * Below `MAP_FLOOR` it shows the list, not a squeezed map: the rail, a column of boxes and the
 * inspector need 176 + 188 + 296 = 660px, and the list opens the same inspector. The toolbar wraps,
 * giving up the status line first (the inspector has the facts), then button words (kept in `title`
 * and `aria-label`); the switches keep their words, or they would be empty boxes.
 */

export const MAP_FLOOR = 640;

/** The rail's width beside the map. */
export const RAIL_WIDTH = 176;
/** The inspector's width beside the map. */
export const INSPECTOR_WIDTH = 296;

/**
 * Measured on the 24px row: the switches, Show, Add relationship, Export and Scan, with gaps
 * (780px), plus about 40px for the scan settings button with its icon only.
 */
const CONTROLS_WITH_LABELS = 820;
/** The status line: "16 collections · 14 relationships · scanned 4 min ago" at `text-10`. */
const STATUS_LINE = 260;
/**
 * The scan settings' words, about 150px for "No limit, 1,000 documents". They drop first,
 * because the menu and the tooltip say the same.
 */
const SETTINGS_TEXT = 150;

export type ToolbarFit = { showStatus: boolean; showLabels: boolean; showSettingsText: boolean };

export function fitToolbar(width: number): ToolbarFit {
  // Before the first measurement the width is 0, and the full row is the right first guess.
  if (width === 0) return { showStatus: true, showLabels: true, showSettingsText: true };
  return {
    showSettingsText: width >= CONTROLS_WITH_LABELS + STATUS_LINE + SETTINGS_TEXT,
    showStatus: width >= CONTROLS_WITH_LABELS + STATUS_LINE,
    showLabels: width >= CONTROLS_WITH_LABELS
  };
}

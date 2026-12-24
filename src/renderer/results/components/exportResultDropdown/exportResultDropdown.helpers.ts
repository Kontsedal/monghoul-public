/**
 * Pure helpers for `ExportResultDropdown`. All three are deterministic given their arguments, so
 * they get their own `*.helpers.test.ts` rather than being reached only through the controller or
 * the bridge.
 */
import type { ExportFormat, ExportMenuPlacement, ExportScope } from './exportResultDropdown.types';

/**
 * The base file name the save dialog is seeded with — **without** an extension.
 * `deps.dialog.saveFileGrant(fileType, defaultName)` appends the extension the type implies
 * (`SAVE_FILTERS` in `platform/services/dialogService.ts`: `json`→`.json`, `csv`→`.csv`,
 * `tsv`→`.tsv`, `excel`→`.xlsx`).
 *
 * The `now` clock is a parameter so this stays pure and testable; the controller command passes a
 * plain `new Date()`.
 */
export function buildDefaultFileName(
  tabTitle: string | undefined,
  scope: ExportScope,
  now: Date
): string {
  const base = (tabTitle ?? '').trim();
  const sanitized =
    base
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '') || 'query-results';
  const pad = (n: number) => String(n).padStart(2, '0');
  const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = scope === 'all' ? '-all' : '';
  return `${sanitized}${suffix}-${timestamp}`;
}

/** Map our UI `ExportFormat` to the server's lowercase format codes. */
export function toServerFormat(format: ExportFormat): 'json' | 'csv' | 'tsv' | 'xlsx' {
  return format === 'excel' ? 'xlsx' : format;
}

/**
 * The format of a file the server writes with its CSV writer: TSV is CSV with a tab between the
 * fields. MongoDB's exports and a SQL draft's All rows take it this way.
 */
export function delimitedFileOf(format: ExportFormat): {
  format: 'json' | 'csv' | 'xlsx';
  csvDelimiter?: '\t';
} {
  if (format === 'tsv') return { format: 'csv', csvDelimiter: '\t' };
  return { format: format === 'excel' ? 'xlsx' : format };
}

/** The gap between the trigger and the menu, and the margin the menu keeps from the window edge. */
const MENU_GAP = 6;
const VIEWPORT_MARGIN = 8;

/**
 * Below the trigger, or above it when the room below cannot hold the menu and the room above is
 * larger (the header can sit low when the editor is dragged tall). Above, it is placed by `bottom`,
 * so a longer scope line grows upward. `maxHeight` is the chosen side's room, so in a short window
 * it scrolls. `menuHeight` is the uncapped height, or a capped menu would measure as fitting.
 */
export function placeExportMenu(
  anchor: { top: number; bottom: number; right: number },
  menuHeight: number,
  viewport: { width: number; height: number }
): ExportMenuPlacement {
  const right = viewport.width - anchor.right;
  const roomBelow = viewport.height - VIEWPORT_MARGIN - (anchor.bottom + MENU_GAP);
  const roomAbove = anchor.top - MENU_GAP - VIEWPORT_MARGIN;
  if (menuHeight > roomBelow && roomAbove > roomBelow) {
    return { bottom: viewport.height - anchor.top + MENU_GAP, right, maxHeight: roomAbove };
  }
  return { top: anchor.bottom + MENU_GAP, right, maxHeight: roomBelow };
}

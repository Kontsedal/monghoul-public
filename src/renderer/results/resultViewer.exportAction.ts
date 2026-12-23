/**
 * Export Loaded Results and Ctrl+K's Export results: both open the result
 * header's export menu, the one export window of both engines, at its button. The row is in a
 * result's own menu, which opens on the grid's empty places; its feature is the Export button's,
 * so hiding the button hides the row too.
 */

import type { ToastService } from '@renderer/platform/services';
import type {
  ActionAvailability,
  ActionDescriptor
} from '@renderer/workspace/providers/providerActions';
import type { ExportResultDropdownApi } from './components/exportResultDropdown/exportResultDropdown.controller';

/** The action's ID in both engines' result menus. */
export const EXPORT_LOADED_ACTION_ID = 'result.exportLoaded';

/** Why the menu cannot open: the tab has no result yet. */
export const NO_RESULT_TO_EXPORT_TEXT = 'There is no result to export. Run the query first.';

/** The export menu of a result, or why there is none. */
export type ExportMenuOf = () => ExportResultDropdownApi | string;

function availability(menu: ExportResultDropdownApi | string): ActionAvailability {
  const refusal = typeof menu === 'string' ? menu : menu.openRefusal.peek();
  return refusal === null ? { ok: true } : { ok: false, reason: refusal };
}

/** Export Loaded Results: it opens the export menu on its Loaded scope. */
export function exportLoadedDescriptor<Kind extends string, Target>(
  targets: readonly Kind[],
  menuOf: ExportMenuOf
): ActionDescriptor<Kind, Target> {
  return {
    id: EXPORT_LOADED_ACTION_ID,
    label: 'Export Loaded Results',
    icon: 'export',
    featureId: 'resultHeader.export',
    targets,
    availability: () => availability(menuOf())
  };
}

/** The action's handler: open the menu on the Loaded scope. */
export function openLoadedExport(menuOf: ExportMenuOf): void {
  const menu = menuOf();
  if (typeof menu !== 'string') menu.openMenu('loaded');
}

/** Ctrl+K's Export results: open the menu as it is, or say why it cannot open. */
export function openExportFromCommand(menuOf: ExportMenuOf, toast: Pick<ToastService, 'info'>) {
  const menu = menuOf();
  const refusal = typeof menu === 'string' ? menu : menu.openMenu();
  if (refusal !== null) toast.info('Export unavailable', { detail: refusal });
}

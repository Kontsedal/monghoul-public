/**
 * The export dropdown's mount point (named so because `resultHeader.tsx` imports it by this path).
 * It attaches: `resultViewerController` owns the controller as a 0-or-1 `attachWhen` child gated on
 * this button's own JSX condition, so both appear and vanish together. The api arrives as a prop
 * through `ResultHeader`; the other props are pushed inputs, so nothing remounts.
 */

import type { ExportResultDropdownApi } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import type { ExportResultDropdownProps } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.types';
import { useExportResultDropdownBridge } from './exportResultDropdown.bridge';
import { ExportResultDropdownView } from './exportResultDropdown.view';

export type { ExportResultDropdownProps };

export const ExportResultDropdown = ({
  api,
  ...props
}: { api: ExportResultDropdownApi | null; compact?: boolean } & ExportResultDropdownProps) => {
  // `null` while the predicate is false.
  if (api === null) return null;
  return <ExportResultDropdownBound api={api} {...props} />;
};

/** Split out so the bridge's hooks are never called conditionally. */
function ExportResultDropdownBound({
  api,
  compact = false,
  ...props
}: { api: ExportResultDropdownApi; compact?: boolean } & ExportResultDropdownProps) {
  const controller = useExportResultDropdownBridge(api, props);
  return <ExportResultDropdownView controller={controller} compact={compact} />;
}

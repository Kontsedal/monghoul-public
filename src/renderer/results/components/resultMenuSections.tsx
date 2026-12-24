import type { MenuSection } from '@renderer/components/menu';
import { type ActionIcons, toMenuSections } from '@renderer/workspace/menus/actionMenuSections';
import type { ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import {
  MdAdd,
  MdArrowDownward,
  MdArrowUpward,
  MdCheckBox,
  MdClear,
  MdCompare,
  MdContentCopy,
  MdContentPaste,
  MdDelete,
  MdEdit,
  MdFileDownload,
  MdFilterAltOff,
  MdFilterList,
  MdKey,
  MdOpenInNew,
  MdPushPin,
  MdRefresh,
  MdRemoveCircleOutline,
  MdSwapHoriz,
  MdUndo
} from 'react-icons/md';

const RESULT_ICONS: ActionIcons = {
  edit: <MdEdit size={14} />,
  filter: <MdFilterList size={14} />,
  // A SQL result's Exclude This Value and its query sorts.
  exclude: <MdFilterAltOff size={14} />,
  sortAsc: <MdArrowUpward size={14} />,
  sortDesc: <MdArrowDownward size={14} />,
  unset: <MdRemoveCircleOutline size={14} />,
  copy: <MdContentCopy size={14} />,
  key: <MdKey size={14} />,
  select: <MdCheckBox size={14} />,
  clone: <MdContentPaste size={14} />,
  insert: <MdAdd size={14} />,
  delete: <MdDelete size={14} />,
  diff: <MdCompare size={14} />,
  pin: <MdPushPin size={14} />,
  fitWidth: <MdSwapHoriz size={14} />,
  // A SQL result's Inspect Value and Open Table, and its Refresh Results.
  open: <MdOpenInNew size={14} />,
  refresh: <MdRefresh size={14} />,
  // A SQL grid's Revert and Undo, and Clear Selection and Discard Changes: every row of a result
  // menu draws an icon, so the labels line up.
  undo: <MdUndo size={14} />,
  clear: <MdClear size={14} />,
  // Export Loaded Results: the Export button's own icon.
  export: <MdFileDownload size={14} />
};

/**
 * A result menu's rows as `Menu` takes them: the logic rows
 * (`resultViewer.actions.ts`), after the reference row the Database Map's links build here when
 * the value is one.
 */
export function resultMenuSections(
  sections: readonly ActionMenuSection[],
  reference?: MenuSection | null
): MenuSection[] {
  const rows = toMenuSections(sections, RESULT_ICONS);
  return reference ? [reference, ...rows] : rows;
}

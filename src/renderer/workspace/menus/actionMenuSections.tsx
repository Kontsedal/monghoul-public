import type { MenuItem, MenuSection } from '@renderer/components/menu';
import type { ActionMenuRow, ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import type { ActionIconToken } from '@renderer/workspace/providers/providerActions';
import type { ReactNode } from 'react';
import {
  MdArrowForward,
  MdClearAll,
  MdClose,
  MdContentCopy,
  MdDeleteOutline,
  MdEdit,
  MdHorizontalSplit,
  MdKey,
  MdMyLocation,
  MdOpenInNew,
  MdPlayArrow,
  MdPlaylistPlay,
  MdSettings,
  MdSmartToy,
  MdSpeed,
  MdStop,
  MdVerticalSplit
} from 'react-icons/md';

/**
 * The icon each token draws, for the tokens a menu shows. A row shows an icon
 * only when its menu asks for it (`ActionRowOptions.icon`); a token with no entry draws none.
 */
/** The icon each token draws: a menu's own map, or these. */
export type ActionIcons = Partial<Record<ActionIconToken, ReactNode>>;

const ICONS: ActionIcons = {
  settings: <MdSettings size={15} />,
  run: <MdPlayArrow size={16} />,
  stop: <MdStop size={16} />,
  explain: <MdSpeed size={16} />,
  runScript: <MdPlaylistPlay size={16} />,
  clone: <MdContentCopy size={16} />,
  reveal: <MdMyLocation size={16} />,
  rename: <MdEdit size={16} />,
  splitRight: <MdVerticalSplit size={16} />,
  splitDown: <MdHorizontalSplit size={16} />,
  move: <MdArrowForward size={16} />,
  detach: <MdOpenInNew size={16} />,
  close: <MdClose size={16} />,
  closeOthers: <MdClearAll size={16} />,
  ai: <MdSmartToy size={16} />,
  edit: <MdEdit size={14} />,
  password: <MdKey size={14} />,
  delete: <MdDeleteOutline size={14} />
};

function toMenuItem(row: ActionMenuRow, icons: ActionIcons): MenuItem {
  const icon = row.icon ? icons[row.icon] : undefined;
  return {
    id: row.id,
    label: row.label,
    ...(icon ? { icon } : {}),
    ...(row.shortcut ? { shortcut: row.shortcut } : {}),
    ...(row.danger ? { danger: true } : {}),
    ...(row.disabled ? { disabled: true } : {}),
    ...(row.disabledReason ? { disabledReason: row.disabledReason } : {}),
    ...(row.hint ? { hint: row.hint } : {}),
    ...(row.featureId ? { featureId: row.featureId } : {}),
    ...(row.actionId ? { actionId: row.actionId } : {}),
    ...(row.separator ? { separator: true } : {}),
    // A setting's row is an on-off row with a check mark (`menuitemcheckbox`).
    ...(row.checked === undefined ? {} : { checked: row.checked, checkbox: true }),
    ...(row.children ? { children: row.children.map((child) => toMenuItem(child, icons)) } : {}),
    ...(row.onClick ? { onClick: row.onClick } : {})
  };
}

/**
 * The rows of a logic menu model, as `Menu` takes them. A menu whose
 * icons differ from the sidebar's passes its own map.
 */
export function toMenuSections(
  sections: readonly ActionMenuSection[],
  icons: ActionIcons = ICONS
): MenuSection[] {
  return sections.map((section) => ({
    id: section.id,
    items: section.items.map((row) => toMenuItem(row, icons)),
    ...(section.title ? { title: section.title } : {})
  }));
}

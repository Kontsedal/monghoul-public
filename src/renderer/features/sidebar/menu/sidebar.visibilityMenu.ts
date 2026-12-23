/**
 * The Hide and Show Again rows of the tree's menus (`@shared/tree/treeChildFilters`): one section of
 * its own, just above the destructive one, on a MongoDB database and collection, a PostgreSQL
 * database, schema and relation, and a ClickHouse database and object.
 *
 * A shown row offers Hide, and a hidden one Show Again, or Show in Every Database where MongoDB's
 * every-database rule hides it. A SQL profile's own database offers Hide off, with the reason.
 */
import type { ActionMenu, ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import { type RowVisibility, showAgainLabel } from '../rows/sidebar.hiddenRows';
import type { ContextMenuTarget } from '../sidebar.types';
import type { SidebarTargetKind } from './sidebar.actions';

export function visibilitySection(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: ContextMenuTarget,
  visibility: RowVisibility | undefined
): ActionMenuSection[] {
  if (!visibility) return [];
  // Only the kinds the two actions name take them, whatever visibility a caller passes.
  if (!menu.registry.get('catalog.show')?.targets.includes(target.type)) return [];
  // The Pinned section shows its pins whatever the tree hides: a pin's menu has neither.
  if (target.type === 'collection' && target.pinned) return [];
  if (visibility.hidden) {
    const label = showAgainLabel(visibility);
    return [
      { id: 'visibility', items: [menu.row('catalog.show', target, { rowId: 'show', label })] }
    ];
  }
  const hide = menu.row('catalog.hide', target, { rowId: 'hide' });
  const row = visibility.locked
    ? { ...hide, disabled: true, disabledReason: visibility.locked }
    : hide;
  return [{ id: 'visibility', items: [row] }];
}

/**
 * The sections of a menu with the visibility section placed just above the destructive one, or
 * last when the menu has none.
 */
export function withVisibilitySection(
  sections: ActionMenuSection[],
  visibility: ActionMenuSection[]
): ActionMenuSection[] {
  if (visibility.length === 0) return sections;
  const destructive = sections.findIndex((section) => section.id === 'destructive');
  if (destructive < 0) return [...sections, ...visibility];
  return [...sections.slice(0, destructive), ...visibility, ...sections.slice(destructive)];
}

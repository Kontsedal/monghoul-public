/**
 * The tree's hidden rows (`@shared/tree/treeChildFilters`), built the same way for MongoDB, PostgreSQL
 * and ClickHouse. A container whose listed children the filter hides ends with one "3 hidden" row,
 * closed at first draw and not saved as expanded (`sidebar.expansion.ts`); open, it shows them dim
 * with Show Again, each the engine's own row with its own ID and menu. No hidden row when only
 * system databases are hidden (every new connection hides them; the settings show them), and none
 * while the search filter is set.
 */
import { CH_SYSTEM_DATABASES } from '@shared/providers/clickhouse/clickhouseLimits';
import { POSTGRESQL_MAINTENANCE_DATABASE } from '@shared/providers/providerUiState';
import {
  childFilterOf,
  hiddenByEveryDatabaseRule,
  isChildVisible,
  type TreeFilter
} from '@shared/tree/treeChildFilters';
import { hiddenRowId } from '../utils/hiddenRowIds';
import type { SidebarRow } from './sidebar.rows';

/** The databases each engine hides on a new connection; MongoDB's as the modal seeds them. */
const SYSTEM_DATABASES: Readonly<Record<string, readonly string[]>> = {
  mongodb: ['admin', 'config', 'local'],
  postgresql: [POSTGRESQL_MAINTENANCE_DATABASE],
  clickhouse: CH_SYSTEM_DATABASES
};

/**
 * What the Hide and Show Again of one row read: where the row is, whether a rule hides it, and
 * the names of its container's listed children.
 */
export interface RowVisibility {
  providerId: string;
  connectionId: string;
  /** The row's container under the connection: `[]` for a database. */
  path: string[];
  name: string;
  hidden: boolean;
  /** MongoDB's every-database rule hides it: Show Again shows it in every database. */
  everyDatabase: boolean;
  /** Its container's rule shows only it, so a Hide hides every listed child (`hideIn`). */
  lastShown: boolean;
  listed: string[];
  /** Why the row takes no Hide: a SQL profile's own database always shows. */
  locked?: string;
}

/** The tree's Hide and Show Again (`sidebar.visibility.ts`). */
export type ChangeVisibility = (visibility: RowVisibility, action: 'hide' | 'show') => void;

/** A row's visibility under a connection's tree filter. */
export function rowVisibility(
  filter: TreeFilter,
  where: { providerId: string; connectionId: string; path: string[]; name: string },
  listed: readonly string[],
  ownDatabase?: string
): RowVisibility {
  const { path, name } = where;
  const rule =
    path.length === 0
      ? { mode: filter.dbFilterMode ?? 'ignore', names: filter.filteredDatabases ?? [] }
      : childFilterOf(filter.childFilters, path);
  const own = path.length === 0 && ownDatabase !== undefined && name === ownDatabase;
  return {
    ...where,
    hidden: !own && !isChildVisible(filter, path, name),
    everyDatabase: hiddenByEveryDatabaseRule(filter, path, name),
    lastShown: rule?.mode === 'allow' && rule.names.length === 1 && rule.names[0] === name,
    listed: [...listed],
    ...(own ? { locked: 'The tree always shows the database this connection opens.' } : {})
  };
}

/** The label of a hidden child's Show Again, which names its reach. */
export function showAgainLabel(visibility: Pick<RowVisibility, 'everyDatabase'>): string {
  return visibility.everyDatabase ? 'Show in Every Database' : 'Show Again';
}

/** The tooltip of a hidden child's Show Again button. */
export function showAgainTitle(visibility: Pick<RowVisibility, 'everyDatabase'>): string {
  return visibility.everyDatabase ? 'Show in every database' : 'Show again';
}

/** The items a filter shows, and the items it hides, in their order. */
export function splitShown<T>(items: readonly T[], shown: (item: T) => boolean) {
  const visible: T[] = [];
  const hidden: T[] = [];
  for (const item of items) (shown(item) ? visible : hidden).push(item);
  return { visible, hidden };
}

/**
 * Whether a container draws its hidden row: it has hidden children, and at the connection level
 * at least one of them is not a system database of the engine.
 */
export function drawsHiddenRow(
  providerId: string,
  path: readonly string[],
  hiddenNames: readonly string[]
): boolean {
  if (hiddenNames.length === 0) return false;
  if (path.length > 0) return true;
  const system = SYSTEM_DATABASES[providerId] ?? [];
  return hiddenNames.some((name) => !system.includes(name));
}

/**
 * A hidden child: the engine's row, its label dim, and Show Again at its end in place of the
 * refresh button. The row sits one level deeper than a shown one, so two buttons at its end leave
 * its icon no room in a narrow sidebar (`layout:check` at 760px). F5 and the menu's Refresh still
 * refresh it.
 */
export function hiddenChild(row: SidebarRow, title: string, run: () => void): SidebarRow {
  const { refresh: _refresh, ...suffix } = row.suffix ?? {};
  return {
    ...row,
    dimmed: true,
    suffix: { ...suffix, show: { rowId: row.id, title, run } }
  };
}

/**
 * A container's hidden row with its hidden children, last among the container's children. It
 * never sticks: a hidden database under it sticks as a shown one does.
 */
export function hiddenRow(parentId: string, children: SidebarRow[], noun: string): SidebarRow {
  const count = children.length;
  return {
    id: hiddenRowId(parentId),
    label: { kind: 'hidden', count, noun },
    title: `${count} hidden ${noun}. Open to see them.`,
    icon: { kind: 'hidden' },
    expandable: true,
    stickyLevel: null,
    children
  };
}

/**
 * The ClickHouse rows of the connection tree, as data, called by `sidebar.clickhouseTree.ts` per
 * root and placed by `buildTreeNodes`. Root, databases, objects: PostgreSQL's shape without
 * schemas, with every SQL engine's root, status and kind rows (`sidebar.sqlRows.ts`). A database's
 * tables, views, materialized views and dictionaries form one flat list by kind; each kind keeps
 * its own status line and Load more, and an empty kind draws none. Filtered databases are not
 * drawn, except the profile's own. An object's tooltip names its engine, rows and size when kept.
 */

import { formatBytes } from '@renderer/utils/formatters';
import type { ClickhouseCatalogItem } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { PostgresqlTreeOptions } from '@shared/providers/providerUiState';
import { isChildVisible } from '@shared/tree/treeChildFilters';
import { splitShown } from '../../rows/sidebar.hiddenRows';
import { type CatalogRowKind, type SidebarRow, statusRow } from '../../rows/sidebar.rows';
import type { SqlRelationView } from '../sidebar.sqlRelation';
import { relationChildRows } from '../sidebar.sqlRelationRows';
import {
  createSqlRowKit,
  isShownDatabase,
  rootMatches,
  type SqlRootInput,
  type SqlRootRows,
  sqlRootRow
} from '../sidebar.sqlRows';
import type { ClickhouseGroupRow, ClickhouseListingView } from './sidebar.clickhouseNavigation';

export interface ClickhouseRowsSource {
  listings: ReadonlyMap<string, ClickhouseListingView>;
  tree: PostgresqlTreeOptions;
  /** The profile's own database, which the filter never hides. */
  ownDatabase?: string | undefined;
  groupsOf(database: ClickhouseCatalogItem): readonly ClickhouseGroupRow[];
  loadMore(rowId: string): void;
  refresh(rowId: string): void;
  /** An open object row's columns and skip indexes; undefined while it is closed. */
  relationOf(rowId: string): SqlRelationView | undefined;
  /** A hidden child's Show Again; `path` is `[]` for a database. No hidden row without it. */
  showAgain?: (path: string[], name: string) => void;
}

export interface ClickhouseRootInput extends SqlRootInput {
  /** The member, or undefined before the root first expands. */
  source: ClickhouseRowsSource | undefined;
}

const KIND_WORD: Record<ClickhouseCatalogItem['kind'], string> = {
  database: 'database',
  table: 'table',
  view: 'view',
  'materialized-view': 'materialized view',
  dictionary: 'dictionary'
};

/** "1,286,144 rows · 39.3 MB", from the server's own counts; empty when the engine keeps none. */
function sizeOf(item: ClickhouseCatalogItem): string {
  const { metadata } = item;
  if (!('totalRows' in metadata)) return '';
  const parts: string[] = [];
  if (metadata.totalRows !== null) {
    const rows = BigInt(metadata.totalRows);
    parts.push(`${rows.toLocaleString('en-US')} ${rows === 1n ? 'row' : 'rows'}`);
  }
  if (metadata.totalBytes !== null) parts.push(formatBytes(Number(metadata.totalBytes)));
  return parts.map((part) => ` · ${part}`).join('');
}

/** A row's tooltip: where it is, what it is, its engine, and its rows and size. */
export function clickhouseTitleOf(item: ClickhouseCatalogItem): string {
  const { locator } = item;
  if (locator.kind === 'database') return `${locator.database} · database`;
  const engine = item.metadata.engine ? ` · ${item.metadata.engine}` : '';
  return `${locator.database}.${locator.name} · ${KIND_WORD[item.kind]}${engine}${sizeOf(item)}`;
}

export function buildClickhouseRoot(input: ClickhouseRootInput): SqlRootRows | null {
  const { source, color } = input;
  if (!rootMatches(input.name, input.searchTerm)) return null;
  const term = input.searchTerm.toLowerCase().trim();
  const rootId = `connection:${input.connectionId}`;
  const { statusActions, refreshSuffix, withStatus, itemsOf, kindRows, hiddenRows } =
    createSqlRowKit(source, term);
  const showAgain = source?.showAgain;

  const objectRow = (item: ClickhouseCatalogItem): SidebarRow => ({
    id: item.id,
    label: { kind: 'name', text: item.name, term: '', spoken: KIND_WORD[item.kind] },
    title: clickhouseTitleOf(item),
    icon: { kind: 'catalog', catalog: item.kind as CatalogRowKind, color },
    stickyLevel: null,
    // An object opens to its columns from its chevron; a click selects it.
    ...(term
      ? {}
      : {
          expandable: true,
          opensFromChevron: true,
          children: relationChildRows(item.id, source?.relationOf(item.id))
        })
  });

  /**
   * A database's children: its objects, one kind after another, as PostgreSQL's schema, or one
   * line when every kind is empty.
   */
  const contentOf = (database: ClickhouseCatalogItem): SidebarRow[] => {
    if (!source) return [];
    const groups = source.groupsOf(database);
    const path = [database.name];
    const kinds = kindRows(groups, objectRow, true, (item) =>
      isChildVisible(source.tree, path, item.name)
    );
    const first = groups[0];
    // Every kind is empty: one line says so, on the first kind's listing.
    if (kinds.empty && first && !term) {
      return [statusRow(first.id, { kind: 'note', text: 'No tables or views', actions: [] })];
    }
    const hidden = kinds.hidden.map((item) => ({ name: item.name, row: objectRow(item) }));
    return [
      ...kinds.rows,
      ...hiddenRows('clickhouse', database.id, path, hidden, 'tables and views', showAgain)
    ];
  };

  const databaseRow = (item: ClickhouseCatalogItem): SidebarRow => {
    const groups = source?.groupsOf(item) ?? [];
    return {
      id: item.id,
      label: { kind: 'name', text: item.name, term: '', spoken: 'database' },
      title: clickhouseTitleOf(item),
      icon: { kind: 'catalog', catalog: 'database', color },
      expandable: true,
      stickyLevel: 1,
      ...(groups[0]
        ? { suffix: refreshSuffix(item.id, `Refresh the tables and views of ${item.name}`) }
        : {}),
      children: contentOf(item)
    };
  };

  const shownDatabase = (item: ClickhouseCatalogItem) =>
    !source || isShownDatabase(item.name, source.tree, source.ownDatabase);

  const row = sqlRootRow(input, refreshSuffix(rootId, 'Refresh the databases'), () => {
    const { visible: shown, hidden } = splitShown(itemsOf(rootId), shownDatabase);
    const hiddenRow = hiddenRows(
      'clickhouse',
      rootId,
      [],
      hidden.map((database) => ({ name: database.name, row: databaseRow(database) })),
      'databases',
      showAgain
    );
    // The line counts the shown databases, and says when the filter hides them all.
    // A hidden row says it in its place.
    return [
      ...withStatus(
        rootId,
        'databases',
        shown.map(databaseRow),
        undefined,
        hiddenRow.length > 0 ? 0 : hidden.length
      ),
      ...hiddenRow
    ];
  });
  return { row, statusActions };
}

/**
 * The SQLite rows of the connection tree, as data. `sidebar.sqliteTree.ts` calls it for each
 * SQLite root, and `buildTreeNodes` places the root where the `connections` section puts it.
 *
 * Root → objects: the file's tables and views in one flat list with a kind icon, one kind after
 * another, as ClickHouse's database and PostgreSQL's schema. A table's indexes and triggers are
 * under it. The root row and the listing's status line are every SQL engine's
 * (`sidebar.sqlRows.ts`). An object's tooltip says what it is: a table's columns and facts, an
 * index's or a trigger's table.
 */
import type { SqliteCatalogItem } from '@shared/providers/sqlite/sqliteCatalog';
import { SQLITE_KIND_ORDER } from '@shared/providers/sqlite/sqliteNavigation';
import type { SidebarRow } from '../../rows/sidebar.rows';
import type { SqlRelationView } from '../sidebar.sqlRelation';
import { relationChildRows } from '../sidebar.sqlRelationRows';
import {
  createSqlRowKit,
  rootMatches,
  type SqlRootInput,
  type SqlRootRows,
  sqlRootRow
} from '../sidebar.sqlRows';
import type { SqliteListingView } from './sidebar.sqliteNavigation';

export interface SqliteRowsSource {
  listings: ReadonlyMap<string, SqliteListingView>;
  /** An open table's or view's columns; undefined while it is closed. */
  relationOf(rowId: string): SqlRelationView | undefined;
  /** Retry and the refresh button of the root's listing. */
  refresh(): void;
}

export interface SqliteRootInput extends SqlRootInput {
  /** The member, or undefined before the root first expands. */
  source: SqliteRowsSource | undefined;
}

const KIND_WORD: Record<SqliteCatalogItem['kind'], string> = {
  table: 'table',
  view: 'view',
  index: 'index',
  trigger: 'trigger'
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** A name as the tree shows it: SQLite allows an empty name, which shows as `""`. */
export const shownName = (name: string) => (name === '' ? '""' : name);

/** A row's tooltip: the object's name, what it is, and its facts. */
export function sqliteTitleOf(item: SqliteCatalogItem): string {
  const { metadata } = item;
  const name = shownName(item.name);
  if (metadata.kind === 'table') {
    const facts = [
      metadata.tableType === 'virtual' ? 'virtual table' : 'table',
      plural(metadata.columnCount, 'column'),
      ...(metadata.withoutRowid ? ['WITHOUT ROWID'] : []),
      ...(metadata.strict ? ['STRICT'] : [])
    ];
    return `${name} · ${facts.join(' · ')}`;
  }
  if (metadata.kind === 'view') return `${name} · view · ${plural(metadata.columnCount, 'column')}`;
  return `${name} · ${KIND_WORD[item.kind]} on ${shownName(metadata.table)}`;
}

/** The kinds' order, then the listing's own order (the name's bytes) inside a kind. */
const rank = (item: SqliteCatalogItem) => SQLITE_KIND_ORDER.indexOf(item.kind);

export function buildSqliteRoot(input: SqliteRootInput): SqlRootRows | null {
  const { source, color } = input;
  if (!rootMatches(input.name, input.searchTerm)) return null;
  const term = input.searchTerm.toLowerCase().trim();
  const rootId = `connection:${input.connectionId}`;
  const { statusActions, refreshSuffix, withStatus, itemsOf } = createSqlRowKit(
    source && { listings: source.listings, loadMore: () => {}, refresh: () => source.refresh() },
    term
  );

  const objectRow = (item: SqliteCatalogItem): SidebarRow => ({
    id: item.id,
    label: { kind: 'name', text: shownName(item.name), term: '', spoken: KIND_WORD[item.kind] },
    title: sqliteTitleOf(item),
    icon: { kind: 'catalog', catalog: item.kind, color },
    stickyLevel: null,
    // A table or a view opens to its columns, indexes and triggers from its chevron; a click
    // selects it, and a double-click browses it.
    ...(term
      ? {}
      : {
          expandable: true,
          opensFromChevron: true,
          children: relationChildRows(item.id, source?.relationOf(item.id))
        })
  });

  const row = sqlRootRow(input, refreshSuffix(rootId, 'Refresh the objects'), () => {
    // The root lists tables and views, as PostgreSQL's schema does; a table's indexes and
    // triggers are under it.
    const items = [...itemsOf(rootId)]
      .filter((item) => item.kind === 'table' || item.kind === 'view')
      .sort((a, b) => rank(a) - rank(b));
    return withStatus(rootId, 'tables or views', items.map(objectRow));
  });
  return { row, statusActions };
}

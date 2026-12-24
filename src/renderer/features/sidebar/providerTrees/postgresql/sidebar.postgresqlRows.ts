/**
 * The PostgreSQL rows of the connection tree, as data, called by `sidebar.postgresqlTree.ts` per
 * root and placed by `buildTreeNodes`. Root, databases, schemas, objects (tables, views,
 * materialized views, foreign tables, by kind); filtered databases are not drawn
 * (`isVisibleUnderFilter`). A schema's relations form one flat list; its other kinds sit under
 * `Other objects` when all object types show, never as an empty row. A database with one folded
 * schema shows its children directly. One status row per listing (loading, denied, gone, failed,
 * empty, stale, or `N loaded` with Load more). Root, status and kind rows are every SQL engine's
 * (`sidebar.sqlRows.ts`).
 */

import type { PostgresqlCatalogItem } from '@shared/providers/postgresql/postgresqlCatalog';
import {
  POSTGRESQL_RELATION_GROUPS,
  postgresqlItemLabel
} from '@shared/providers/postgresql/postgresqlNavigation';
import type { PostgresqlTreeOptions } from '@shared/providers/providerUiState';
import { isChildVisible } from '@shared/tree/treeChildFilters';
import { splitShown } from '../../rows/sidebar.hiddenRows';
import { type PostgresqlRowKind, type SidebarRow, statusRow } from '../../rows/sidebar.rows';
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
import type { PostgresqlListingView } from './sidebar.postgresqlListing';
import type { PostgresqlGroupRow } from './sidebar.postgresqlNavigation';

const RELATION_GROUP_IDS: ReadonlySet<string> = new Set(
  POSTGRESQL_RELATION_GROUPS.map((group) => group.id)
);
const isRelationGroup = (group: PostgresqlGroupRow) => RELATION_GROUP_IDS.has(group.groupId);

/** The kinds whose rows open to their columns and indexes. */
const RELATION_KINDS: ReadonlySet<string> = new Set([
  'table',
  'view',
  'materialized-view',
  'foreign-table'
]);

/** What the builder reads of a navigation member. */
export interface PostgresqlRowsSource {
  listings: ReadonlyMap<string, PostgresqlListingView>;
  tree: PostgresqlTreeOptions;
  /** The profile's own database, which the filter never hides. */
  ownDatabase?: string | undefined;
  groupsOf(schema: PostgresqlCatalogItem): readonly PostgresqlGroupRow[];
  otherRowOf(schema: PostgresqlCatalogItem): PostgresqlGroupRow;
  foldedSchemaOf(databaseRowId: string): PostgresqlCatalogItem | undefined;
  loadMore(rowId: string): void;
  refresh(rowId: string): void;
  /** An open relation row's columns and indexes; undefined while it is closed. */
  relationOf(rowId: string): SqlRelationView | undefined;
  /** A hidden child's Show Again; `path` is `[]` for a database. No hidden row without it. */
  showAgain?: (path: string[], name: string) => void;
}

export interface PostgresqlRootInput extends SqlRootInput {
  /** The member, or undefined before the root first expands. */
  source: PostgresqlRowsSource | undefined;
}

export type PostgresqlRootRows = SqlRootRows;

const KIND_WORD: Record<PostgresqlRowKind, string> = {
  database: 'database',
  schema: 'schema',
  group: 'group',
  table: 'table',
  'partitioned-table': 'partitioned table',
  view: 'view',
  'materialized-view': 'materialized view',
  'foreign-table': 'foreign table',
  sequence: 'sequence',
  function: 'function',
  procedure: 'procedure',
  type: 'type'
};

function rowKindOf(item: PostgresqlCatalogItem): PostgresqlRowKind {
  const { metadata } = item;
  if (metadata.kind === 'table' && metadata.partitioned) return 'partitioned-table';
  return item.kind;
}

/** "about 1,200 rows", from PostgreSQL's estimate; never a count. */
function estimateOf(item: PostgresqlCatalogItem): string {
  const { metadata } = item;
  if (!('estimatedRows' in metadata) || metadata.estimatedRows === null) return '';
  if (metadata.estimatedRows < 0) return '';
  return ` · about ${Math.round(metadata.estimatedRows).toLocaleString()} rows`;
}

/** A row's tooltip: where it is, what it is, and an estimate when PostgreSQL has one. */
function titleOf(item: PostgresqlCatalogItem): string {
  const { locator } = item;
  const where =
    locator.kind === 'database'
      ? locator.database
      : locator.kind === 'schema'
        ? `${locator.database}.${locator.schema}`
        : `${locator.schema}.${postgresqlItemLabel(item)}`;
  return `${where} · ${KIND_WORD[rowKindOf(item)]}${estimateOf(item)}`;
}

export function buildPostgresqlRoot(input: PostgresqlRootInput): PostgresqlRootRows | null {
  const { source, color } = input;
  if (!rootMatches(input.name, input.searchTerm)) return null;
  const term = input.searchTerm.toLowerCase().trim();
  const rootId = `connection:${input.connectionId}`;
  const { statusActions, refreshSuffix, withStatus, itemsOf, kindRows, hiddenRows } =
    createSqlRowKit(source, term);
  const showAgain = source?.showAgain;
  /** The child rules of the tree options (`@shared/tree/treeChildFilters`). */
  const visible = (path: string[], name: string) =>
    !source || isChildVisible(source.tree, path, name);

  const objectRow = (item: PostgresqlCatalogItem): SidebarRow => ({
    id: item.id,
    label: {
      kind: 'name',
      text: postgresqlItemLabel(item),
      term: '',
      spoken: KIND_WORD[rowKindOf(item)]
    },
    title: titleOf(item),
    icon: { kind: 'catalog', catalog: rowKindOf(item), color },
    stickyLevel: null,
    // A relation opens to its columns and indexes from its chevron; a click selects it, and a
    // double-click browses it, as a MongoDB collection.
    ...(RELATION_KINDS.has(item.kind) && !term
      ? {
          expandable: true,
          opensFromChevron: true,
          children: relationChildRows(item.id, source?.relationOf(item.id))
        }
      : {})
  });

  /**
   * The `Other objects` row, or null: the options hide the other kinds, or every one of their
   * listings is empty.
   */
  const otherRow = (schema: PostgresqlCatalogItem): SidebarRow | null => {
    if (!source?.tree.showAllKinds) return null;
    const groups = source.groupsOf(schema).filter((group) => !isRelationGroup(group));
    const kinds = kindRows(groups, objectRow);
    if (kinds.empty) return null;
    const row = source.otherRowOf(schema);
    return {
      id: row.id,
      label: { kind: 'text', text: row.label },
      title: `${row.label}: sequences, functions, procedures and types`,
      icon: { kind: 'catalog', catalog: 'group', color },
      expandable: true,
      stickyLevel: null,
      suffix: refreshSuffix(row.id, `Refresh ${row.label.toLowerCase()}`),
      children: kinds.rows
    };
  };

  /**
   * A schema's children: the `Other objects` row, then its relations, kind by kind, then its
   * hidden row. The schema's rule filters its relations, not its other objects.
   */
  const contentOf = (schema: PostgresqlCatalogItem): SidebarRow[] => {
    if (!source) return [];
    const groups = source.groupsOf(schema).filter(isRelationGroup);
    const path = [schema.locator.database, schema.name];
    const kinds = kindRows(groups, objectRow, true, (item) => visible(path, item.name));
    const first = groups[0];
    // Every kind is empty: one line says so, on the first kind's listing.
    const rows =
      kinds.empty && first && !term
        ? [statusRow(first.id, { kind: 'note', text: 'No tables or views', actions: [] })]
        : kinds.rows;
    const others = otherRow(schema);
    const hidden = hiddenRows(
      'postgresql',
      schema.id,
      path,
      kinds.hidden.map((item) => ({ name: item.name, row: objectRow(item) })),
      'tables and views',
      showAgain
    );
    return [...(others ? [others] : []), ...rows, ...hidden];
  };

  const schemaRow = (item: PostgresqlCatalogItem): SidebarRow => {
    const relations = source?.groupsOf(item).find(isRelationGroup);
    return {
      id: item.id,
      label: { kind: 'name', text: item.name, term: '', spoken: 'schema' },
      title: titleOf(item),
      icon: { kind: 'catalog', catalog: 'schema', color },
      expandable: true,
      stickyLevel: null,
      ...(relations
        ? { suffix: refreshSuffix(relations.id, `Refresh the tables and views of ${item.name}`) }
        : {}),
      children: contentOf(item)
    };
  };

  const databaseRow = (item: PostgresqlCatalogItem): SidebarRow => {
    const folded = source?.foldedSchemaOf(item.id);
    const schemas = folded
      ? { visible: [], hidden: [] }
      : splitShown(itemsOf(item.id), (schema) => visible([item.name], schema.name));
    return {
      id: item.id,
      label: { kind: 'name', text: item.name, term: '', spoken: 'database' },
      title: titleOf(item),
      icon: { kind: 'catalog', catalog: 'database', color },
      expandable: true,
      stickyLevel: 1,
      suffix: refreshSuffix(
        item.id,
        folded
          ? `Refresh the tables and views of ${item.name}`
          : `Refresh the schemas of ${item.name}`
      ),
      children: [
        ...withStatus(
          item.id,
          'schemas',
          folded ? contentOf(folded) : schemas.visible.map(schemaRow)
        ),
        ...hiddenRows(
          'postgresql',
          item.id,
          [item.name],
          schemas.hidden.map((schema) => ({ name: schema.name, row: schemaRow(schema) })),
          'schemas',
          showAgain
        )
      ]
    };
  };

  const shownDatabase = (item: PostgresqlCatalogItem) =>
    !source || isShownDatabase(item.name, source.tree, source.ownDatabase);

  const row = sqlRootRow(input, refreshSuffix(rootId, 'Refresh the databases'), () => {
    const { visible: shown, hidden } = splitShown(itemsOf(rootId), shownDatabase);
    const hiddenRow = hiddenRows(
      'postgresql',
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

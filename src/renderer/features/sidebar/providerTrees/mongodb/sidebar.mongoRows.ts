/**
 * A MongoDB connection as tree rows: the connection, its databases, and the collections with their
 * `indexes`, `schema` and `validation` children.
 */

import { encodeTreeId } from '@renderer/utils/treeIds';
import { mongoCatalogItemId } from '@shared/providers/mongodb/mongoCatalog';
import { hiddenByEveryDatabaseRule, isChildVisible } from '@shared/tree/treeChildFilters';
import { collectionChildId, indexRowId } from '@shared/tree/treeChildIds';
import {
  drawsHiddenRow,
  hiddenChild,
  hiddenRow,
  showAgainTitle,
  splitShown
} from '../../rows/sidebar.hiddenRows';
import type { TreeRowExtras } from '../../rows/sidebar.rowExtras';
import type { SidebarRow, StatusLine } from '../../rows/sidebar.rows';
import {
  type Collection,
  type Connection,
  createMongoRowParts,
  type Database,
  type MongoRowParts
} from './sidebar.mongoRowParts';

/** What the rows read of the whole tree's build. `buildTreeNodes` owns the count and the actions. */
export interface MongoRowsBuild {
  loadingKeys: Set<string>;
  connectionStatuses: Record<string, 'online' | 'offline'>;
  extras: TreeRowExtras | undefined;
  /** The search term, trimmed and in lower case. */
  normalizedSearch: string;
  /** Adds rows whose own label matched the search. */
  countMatches: (count: number) => void;
  /** The status line of one list as a row, or no row. */
  statusChild: (parentId: string, line: StatusLine | null) => SidebarRow[];
}

function matchesSearch(name: string, term: string): boolean {
  return name.toLowerCase().includes(term);
}

/** One collection, with its `indexes`, `schema` and `validation` children. */
function collectionRow(
  { connectionId, dbName }: { connectionId: string; dbName: string },
  coll: Collection,
  normalizedSearch: string,
  { refreshSuffix, iconSpins, itemIcon, isCollProtected }: MongoRowParts,
  loadingKeys: Set<string>
): SidebarRow {
  const collectionIdStr = mongoCatalogItemId(connectionId, {
    providerId: 'mongodb',
    version: 1,
    kind: 'collection',
    database: dbName,
    collection: coll.name
  });
  const indexesId = collectionChildId('indexes', collectionIdStr);
  // The one caller of the count, so the count is never 0 (a bare number, no chip).
  const indexCount = coll.indexes?.length || undefined;
  const indexesRefresh = refreshSuffix(indexesId, 'Refresh indexes');

  // Indexes as single expandable child
  const indexesNode: SidebarRow = {
    id: indexesId,
    label: { kind: 'text', text: 'indexes' },
    expandable: true,
    icon: itemIcon(indexesId, iconSpins(indexesId)),
    suffix:
      indexCount || indexesRefresh ? { count: indexCount, refresh: indexesRefresh } : undefined,
    children: coll.indexes?.map((index) => {
      const indexName = index.name || '';
      // Keyed by name, so a refresh that reorders the list keeps each row.
      const indexId = indexRowId(collectionIdStr, indexName);
      return {
        id: indexId,
        label: { kind: 'index', text: indexName },
        icon: itemIcon(indexId, loadingKeys.has(indexId))
      };
    })
  };

  const collectionChildNodes: SidebarRow[] = [indexesNode];

  if (coll.schema) {
    const schemaId = collectionChildId('schema', collectionIdStr);
    collectionChildNodes.push({
      id: schemaId,
      label: { kind: 'text', text: 'schema' },
      icon: itemIcon(schemaId, false)
    });
  }

  if (coll.validation) {
    const validationId = collectionChildId('validation', collectionIdStr);
    collectionChildNodes.push({
      id: validationId,
      label: { kind: 'text', text: 'validation' },
      icon: itemIcon(validationId, false),
      suffix: {
        validation: { level: coll.validation.level, action: coll.validation.action }
      }
    });
  }

  const collectionRefresh = refreshSuffix(collectionIdStr, 'Refresh size and indexes');
  return {
    id: collectionIdStr,
    label: { kind: 'name', text: coll.name, term: normalizedSearch },
    title: coll.name,
    icon: itemIcon(collectionIdStr, iconSpins(collectionIdStr), isCollProtected(coll.name, dbName)),
    expandable: true,
    // Size and indexes, as Cmd/Ctrl+Shift+R refreshes them. Not the documents or the
    // schema, which is why the tooltip names both.
    suffix: collectionRefresh ? { refresh: collectionRefresh } : undefined,
    children: collectionChildNodes
  } satisfies SidebarRow;
}

/** One connection with its rows, or `null` when the search matches nothing in it. */
export function buildConnectionNode(
  connection: Connection,
  build: MongoRowsBuild
): SidebarRow | null {
  const { loadingKeys, connectionStatuses, extras, normalizedSearch, countMatches, statusChild } =
    build;
  const parts = createMongoRowParts(connection, { loadingKeys, extras });
  const {
    isWholeConnectionProtected,
    isDbProtected,
    refreshSuffix,
    iconSpins,
    itemIcon,
    listStatus
  } = parts;
  const treeConnectionId = encodeTreeId('connection', connection.id);
  // The tree filter: the connection's rule, the every-database rule and the child rules.
  const { visible: allVisibleDatabases, hidden: hiddenDatabases } = splitShown(
    connection.databases,
    (db) => isChildVisible(connection, [], db.name)
  );

  /** A database's collections by name, split into the shown and the hidden ones. */
  const splitCollections = (dbName: string, collectionsArr: Collection[]) =>
    splitShown(
      [...collectionsArr].sort((a, b) => a.name.localeCompare(b.name)),
      (coll) => isChildVisible(connection, [dbName], coll.name)
    );

  const isConnected = connectionStatuses[connection.id] === 'online';
  const rowActions = extras?.rowActions;

  /**
   * A hidden child under its container's hidden row: its own row, dim, with Show Again. The
   * search filter draws no hidden row, so a hidden child is built with no term.
   */
  const asHidden = (row: SidebarRow, path: string[], name: string): SidebarRow =>
    hiddenChild(
      row,
      showAgainTitle({ everyDatabase: hiddenByEveryDatabaseRule(connection, path, name) }),
      () => rowActions?.showAgain?.(connection.id, path, name)
    );
  /** Whether a container draws its hidden row: never while filtering, nor without actions. */
  const hiddenRowOf = (path: string[], names: string[]) =>
    !!rowActions?.showAgain && !normalizedSearch && drawsHiddenRow('mongodb', path, names);

  // Search filtering: build database children, filtering by search
  const buildDatabaseNode = (database: Database, normalizedSearch: string) => {
    // The catalog's item ID is this node's ID.
    const dbId = mongoCatalogItemId(connection.id, {
      providerId: 'mongodb',
      version: 1,
      kind: 'database',
      database: database.name
    });
    const collectionsArr =
      database.collections || (database as unknown as { tables?: Collection[] }).tables || [];
    const { visible: visibleCollections, hidden: hiddenCollections } = splitCollections(
      database.name,
      collectionsArr
    );

    // Filter collections by search
    const matchedCollections = normalizedSearch
      ? visibleCollections.filter((coll) => matchesSearch(coll.name, normalizedSearch))
      : visibleCollections;

    // Skip db if searching and no collections match and db name doesn't match
    if (
      normalizedSearch &&
      matchedCollections.length === 0 &&
      !matchesSearch(database.name, normalizedSearch)
    ) {
      return null;
    }

    // If db name matches search, show all its collections
    const dbNameMatches = normalizedSearch ? matchesSearch(database.name, normalizedSearch) : false;
    const collsToShow = dbNameMatches ? visibleCollections : matchedCollections;

    /**
     * Count what MATCHED, not what is on screen. A term that matches a database name shows
     * all its collections, and a term that matches a connection name alone shows the
     * connection with no matched child. Every row whose own label is highlighted counts once,
     * and nothing else does.
     */
    if (normalizedSearch) {
      countMatches(matchedCollections.length);
      if (dbNameMatches) countMatches(1);
    }

    const collectionNode = (coll: Collection, normalizedSearch: string): SidebarRow =>
      collectionRow(
        { connectionId: connection.id, dbName: database.name },
        coll,
        normalizedSearch,
        parts,
        loadingKeys
      );
    const collectionChildren = collsToShow.map((coll) => collectionNode(coll, normalizedSearch));
    const hiddenNames = hiddenCollections.map((coll) => coll.name);
    const drawsHidden = hiddenRowOf([database.name], hiddenNames);

    const dbRefresh = refreshSuffix(dbId, 'Refresh collections');
    const createCollection = rowActions && {
      label: 'Create',
      title: 'Create collection',
      run: () => rowActions.createCollection(connection.id, database.name)
    };

    return {
      id: dbId,
      label: { kind: 'name', text: database.name, term: normalizedSearch },
      title: database.name,
      icon: itemIcon(dbId, iconSpins(dbId), Boolean(isDbProtected(database.name))),
      expandable: true,
      stickyLevel: 1,
      suffix: dbRefresh ? { refresh: dbRefresh } : undefined,
      children: [
        ...statusChild(
          dbId,
          listStatus(
            dbId,
            collectionsArr.length,
            // The hidden row says it when the filter hides them all: no second line.
            drawsHidden ? collectionsArr.length : visibleCollections.length,
            'collection',
            createCollection
          )
        ),
        ...collectionChildren,
        ...(drawsHidden
          ? [
              hiddenRow(
                dbId,
                hiddenCollections.map((coll) =>
                  asHidden(collectionNode(coll, ''), [database.name], coll.name)
                ),
                'collections'
              )
            ]
          : [])
      ]
    } satisfies SidebarRow;
  };
  const dbChildren = allVisibleDatabases
    .map((database) => buildDatabaseNode(database, normalizedSearch))
    .filter(Boolean) as SidebarRow[];
  const hiddenDatabaseNames = hiddenDatabases.map((database) => database.name);
  const drawsHiddenDatabases = hiddenRowOf([], hiddenDatabaseNames);

  // Skip connection if searching and nothing matches
  const connectionNameMatches = normalizedSearch
    ? matchesSearch(connection.name, normalizedSearch)
    : false;
  if (normalizedSearch && dbChildren.length === 0 && !connectionNameMatches) {
    return null;
  }
  if (connectionNameMatches) countMatches(1);

  const connectionRefresh = refreshSuffix(
    treeConnectionId,
    isConnected ? 'Refresh databases' : 'Connect and refresh databases'
  );
  const createDatabase = rowActions && {
    label: 'Create',
    title: 'Create database',
    run: () => rowActions.createDatabase(connection.id)
  };

  return {
    id: treeConnectionId,
    // The icon's shape says `connected` to a sighted reader, and the label says it as text.
    label: {
      kind: 'name',
      text: connection.name,
      term: normalizedSearch,
      connected: isConnected
    },
    title: connection.uri,
    icon: itemIcon(
      treeConnectionId,
      iconSpins(treeConnectionId),
      isWholeConnectionProtected,
      isConnected,
      'mongodb'
    ),
    expandable: true,
    stickyLevel: 0,
    suffix: connectionRefresh ? { refresh: connectionRefresh } : undefined,
    children: [
      ...statusChild(
        treeConnectionId,
        listStatus(
          treeConnectionId,
          connection.databases.length,
          drawsHiddenDatabases ? connection.databases.length : allVisibleDatabases.length,
          'database',
          createDatabase
        )
      ),
      ...dbChildren,
      ...(drawsHiddenDatabases
        ? [
            hiddenRow(
              treeConnectionId,
              hiddenDatabases.flatMap((database) => {
                const row = buildDatabaseNode(database, '');
                return row ? [asHidden(row, [], database.name)] : [];
              }),
              'databases'
            )
          ]
        : [])
    ]
  };
}

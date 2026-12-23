/**
 * The SQLite tree's hover cards, with MongoDB's card data in SQLite's words, as
 * `sidebar.clickhousePreview.ts`. Pure. The root shows the file, status, its one database (`main`),
 * limits and access mode; a table or view shows its kind (with `STRICT` and `WITHOUT ROWID`),
 * columns, and a table's indexes and triggers once described. No row count or size (SQLite has none
 * cheaply). Index and trigger rows have no card.
 */
import type {
  SqliteCatalogItem,
  SqliteObjectDescription
} from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteProfileView } from '@shared/providers/sqlite/sqliteProfile';
import { type PreviewData, profileCardRows } from '../../preview/sidebar.previewData';
import { shownName } from './sidebar.sqliteRows';
import type { SqlitePreviewRow } from './sidebar.sqliteTree';

/**
 * The kind after the path, in the words and order of the row's tooltip (`sqliteTitleOf`):
 * `table · WITHOUT ROWID · STRICT`, `virtual table`, `view`.
 */
function kindLabelOf(item: SqliteCatalogItem): string {
  const facts = item.metadata;
  if (facts.kind !== 'table') return facts.kind;
  return [
    facts.tableType === 'virtual' ? 'virtual table' : 'table',
    ...(facts.withoutRowid ? ['WITHOUT ROWID'] : []),
    ...(facts.strict ? ['STRICT'] : [])
  ].join(' · ');
}

/** The card of a hovered SQLite row, or null when it has none. */
export function sqlitePreviewData(
  row: SqlitePreviewRow,
  extra: {
    view?: SqliteProfileView | undefined;
    description?: SqliteObjectDescription | undefined;
    online?: boolean;
  } = {}
): PreviewData {
  const { item, connectionName } = row;
  if (!item) {
    const view = extra.view;
    if (view?.availability !== 'available' || view.providerId !== 'sqlite') return null;
    const { config } = view;
    return {
      type: 'connection',
      data: {
        connectionName,
        engine: 'SQLite',
        host: config.path,
        // A file is one database, `main`.
        databaseCount: 1,
        resultCap: config.resultCap,
        timeout: config.queryTimeoutMs,
        ...(extra.online === undefined ? {} : { isOnline: extra.online }),
        ...profileCardRows(config, view.settings)
      }
    };
  }
  const { metadata } = item;
  if (metadata.kind !== 'table' && metadata.kind !== 'view') return null;
  const facts = metadata.kind === 'table' ? extra.description?.tableFacts : undefined;
  return {
    type: 'collection',
    data: {
      collectionName: shownName(item.name),
      connectionName,
      dbName: 'main',
      kindLabel: kindLabelOf(item),
      columnCount: metadata.columnCount,
      ...(facts ? { indexCount: facts.indexes.length, triggerCount: facts.triggers.length } : {}),
      suggestions: []
    }
  };
}

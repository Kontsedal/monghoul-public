/**
 * The PostgreSQL tree's hover cards, with MongoDB's card data (`collectionPreviewCard.tsx`) in
 * PostgreSQL's words. Pure. The root shows the connection card from the safe view; a database its
 * listed schemas and size; a schema its tables when all were listed; an object its kind, row
 * estimate (tables and materialized views), size and index count and size. The numbers come from
 * `providerCatalog.postgresqlStats` on hover; until then the card shows what the tree holds, never
 * MongoDB's hints.
 */
import type {
  PostgresqlCatalogItem,
  PostgresqlStats
} from '@shared/providers/postgresql/postgresqlCatalog';
import { postgresqlItemLabel } from '@shared/providers/postgresql/postgresqlNavigation';
import type { PostgresqlProfileView } from '@shared/providers/postgresql/postgresqlProfile';
import { type PreviewData, profileCardRows } from '../../preview/sidebar.previewData';
import type { PostgresqlListingView } from './sidebar.postgresqlListing';
import type { PostgresqlGroupRow } from './sidebar.postgresqlNavigation';

/** What the tree knows of a hovered PostgreSQL row (`PostgresqlTree.previewRowOf`). */
export interface PostgresqlPreviewRow {
  connectionId: string;
  connectionName: string;
  /** The catalog item of a database, schema or object row; absent for the root. */
  item?: PostgresqlCatalogItem;
  /** The open listings of the connection's member, by row ID. */
  listings: ReadonlyMap<string, PostgresqlListingView>;
  /** The kind groups of a schema item, for its table count. */
  groupsOf?: (schema: PostgresqlCatalogItem) => readonly PostgresqlGroupRow[];
}

const KIND_LABEL: Record<string, string> = {
  table: 'table',
  view: 'view',
  'materialized-view': 'materialized view',
  'foreign-table': 'foreign table',
  sequence: 'sequence',
  function: 'function',
  procedure: 'procedure',
  type: 'type'
};

/** A listing's rows when it holds them all; undefined while it loads or holds a part. */
function wholeListing(view: PostgresqlListingView | undefined) {
  if (!view?.listing || view.canLoadMore || view.listing.coverage !== 'complete') return undefined;
  return view.listing.items;
}

/** The card of a hovered PostgreSQL row, or null when it has none. */
export function postgresqlPreviewData(
  row: PostgresqlPreviewRow,
  extra: {
    view?: PostgresqlProfileView | undefined;
    stats?: PostgresqlStats | null | undefined;
    online?: boolean;
  } = {}
): PreviewData {
  const { item, connectionName } = row;
  if (!item) {
    const view = extra.view;
    if (view?.availability !== 'available' || view.providerId !== 'postgresql') {
      return null;
    }
    const { config } = view;
    const databases = wholeListing(row.listings.get(`connection:${row.connectionId}`));
    return {
      type: 'connection',
      data: {
        connectionName,
        engine: 'PostgreSQL',
        host: `${config.host}:${config.port}/${config.database}`,
        databaseCount: databases?.length ?? 0,
        authMethod: 'username-password',
        sslEnabled: config.tls.mode !== 'disable',
        sshEnabled: config.ssh !== undefined,
        resultCap: config.resultCap,
        timeout: config.queryTimeoutMs,
        ...(extra.online === undefined ? {} : { isOnline: extra.online }),
        ...profileCardRows(config, view.settings)
      }
    };
  }
  const { locator } = item;
  if (locator.kind === 'database') {
    const schemas = wholeListing(row.listings.get(item.id));
    const bytes = extra.stats?.kind === 'database' ? extra.stats.bytes : null;
    return {
      type: 'database',
      data: {
        dbName: item.name,
        connectionName,
        ...(schemas ? { collectionCount: schemas.length } : {}),
        childNoun: { one: 'schema', many: 'schemas' },
        ...(bytes === null ? {} : { storageSize: bytes }),
        suggestions: []
      }
    };
  }
  if (locator.kind === 'schema') {
    const tables = row.groupsOf?.(item).find((group) => group.groupId === 'tables');
    const listed = tables ? wholeListing(row.listings.get(tables.id)) : undefined;
    return {
      type: 'database',
      data: {
        dbName: item.name,
        connectionName: `${connectionName} › ${locator.database}`,
        ...(listed ? { collectionCount: listed.length } : {}),
        childNoun: { one: 'table', many: 'tables' },
        suggestions: []
      }
    };
  }
  const relation = extra.stats?.kind === 'relation' ? extra.stats : undefined;
  const metadata = item.metadata as { estimatedRows?: number | null; partitioned?: boolean };
  const estimate = relation?.estimatedRows ?? metadata.estimatedRows ?? null;
  const kind =
    metadata.partitioned === true ? 'partitioned table' : (KIND_LABEL[item.kind] ?? item.kind);
  return {
    type: 'collection',
    data: {
      collectionName: postgresqlItemLabel(item),
      connectionName,
      dbName: `${locator.database}.${locator.schema}`,
      kindLabel: kind,
      ...(estimate !== null && estimate >= 0
        ? { documentCount: Math.round(estimate), countEstimate: true }
        : {}),
      countNoun: 'rows',
      ...(relation?.totalBytes ? { storageSize: relation.totalBytes } : {}),
      ...(relation && relation.indexCount > 0
        ? { indexCount: relation.indexCount, totalIndexSize: relation.indexBytes ?? undefined }
        : {}),
      suggestions: []
    }
  };
}

/**
 * The ClickHouse tree's hover cards, with MongoDB's card data (`collectionPreviewCard.tsx`) in
 * ClickHouse's words, as `sidebar.postgresqlPreview.ts`. Pure. The root shows the connection card
 * from the safe view (host, database, status, listed databases, TLS, SSH, limits, access mode); a
 * database its tables when all were listed; an object its engine and kind with the exact rows and
 * bytes `system.tables` keeps. Only listing data; no stats read on hover.
 */
import type { ClickhouseProfileView } from '@shared/providers/clickhouse/clickhouseProfile';
import { type PreviewData, profileCardRows } from '../../preview/sidebar.previewData';
import type { ClickhouseListingView } from './sidebar.clickhouseNavigation';
import type { ClickhousePreviewRow } from './sidebar.clickhouseTree';

const KIND_LABEL: Record<string, string> = {
  table: 'table',
  view: 'view',
  'materialized-view': 'materialized view',
  dictionary: 'dictionary'
};

/** A listing's rows when it holds them all; undefined while it loads or holds a part. */
function wholeListing(view: ClickhouseListingView | undefined) {
  if (!view?.listing || view.canLoadMore || view.listing.coverage !== 'complete') return undefined;
  return view.listing.items;
}

/** A count or a size from the server's decimal text; undefined for none or a bad value. */
function numberOf(text: string | null): number | undefined {
  if (text === null) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/** The card of a hovered ClickHouse row, or null when it has none. */
export function clickhousePreviewData(
  row: ClickhousePreviewRow,
  extra: { view?: ClickhouseProfileView | undefined; online?: boolean } = {}
): PreviewData {
  const { item, connectionName } = row;
  if (!item) {
    const view = extra.view;
    if (view?.availability !== 'available' || view.providerId !== 'clickhouse') return null;
    const { config } = view;
    const databases = wholeListing(row.listings.get(`connection:${row.connectionId}`));
    return {
      type: 'connection',
      data: {
        connectionName,
        engine: 'ClickHouse',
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
  const { locator, metadata } = item;
  if (locator.kind === 'database') {
    const tables = row.groupsOf?.(item).find((group) => group.groupId === 'tables');
    const listed = tables ? wholeListing(row.listings.get(tables.id)) : undefined;
    return {
      type: 'database',
      data: {
        dbName: item.name,
        connectionName,
        ...(listed ? { collectionCount: listed.length } : {}),
        childNoun: { one: 'table', many: 'tables' },
        suggestions: []
      }
    };
  }
  const rows = 'totalRows' in metadata ? numberOf(metadata.totalRows) : undefined;
  const bytes = 'totalBytes' in metadata ? numberOf(metadata.totalBytes) : undefined;
  const kind = KIND_LABEL[item.kind] ?? item.kind;
  return {
    type: 'collection',
    data: {
      collectionName: item.name,
      connectionName,
      dbName: locator.database,
      // The engine names the kind of table: `MergeTree table`.
      kindLabel: metadata.engine && item.kind === 'table' ? `${metadata.engine} ${kind}` : kind,
      ...(rows === undefined ? {} : { documentCount: rows }),
      countNoun: 'rows',
      ...(bytes === undefined ? {} : { storageSize: bytes }),
      suggestions: []
    }
  };
}

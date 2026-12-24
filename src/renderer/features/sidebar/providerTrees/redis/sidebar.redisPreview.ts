/**
 * The Redis tree's hover cards, with MongoDB's card data in Redis's words, as
 * `sidebar.sqlitePreview.ts`. Pure. The root shows `host:port`, status, the database count from the
 * open listing, TLS, SSH, the time limit and the shared `profileCardRows` (access mode, user, Write
 * protection); a cached listing with no facts from this run says when it was read. A database shows
 * its key count when known. Entry rows have no card (`isPreviewableNode` takes `connection:` and
 * `pr:` rows only).
 */
import type { RedisProfileView } from '@shared/providers/redis/redisProfile';
import { type PreviewData, profileCardRows } from '../../preview/sidebar.previewData';
import { isCounted, redisDatabaseLabel } from './sidebar.redisRows';
import type { RedisPreviewRow } from './sidebar.redisTree';

/** The card of a hovered Redis row, or null when it has none. */
export function redisPreviewData(
  row: RedisPreviewRow,
  extra: { view?: RedisProfileView | undefined; online?: boolean } = {}
): PreviewData {
  const { item, connectionName, listing } = row;
  const facts = listing?.facts;
  if (!item) {
    const view = extra.view;
    if (view?.availability !== 'available' || view.providerId !== 'redis') return null;
    const { config } = view;
    return {
      type: 'connection',
      data: {
        connectionName,
        engine: 'Redis',
        // An IPv6 host is in brackets, as a URL writes it.
        host: `${config.host.includes(':') ? `[${config.host}]` : config.host}:${config.port}`,
        // Only a count this run read: `16+` when CONFIG was refused, none before a listing.
        ...(facts
          ? { databaseCount: `${facts.databases}${facts.databasesAssumed ? '+' : ''}` }
          : {}),
        // The tree shows a cached listing's databases and counts: the card says when it was read.
        ...(!facts && listing && listing.listedAt !== null ? { listedAt: listing.listedAt } : {}),
        ...(view.hasPassword ? { authMethod: 'username-password' } : {}),
        sslEnabled: config.tls.mode !== 'disable',
        sshEnabled: config.ssh !== undefined,
        timeout: config.queryTimeoutMs,
        // The Redis form calls it Command time limit.
        timeoutLabel: 'Command time limit',
        ...(extra.online === undefined ? {} : { isOnline: extra.online }),
        // An empty user is Redis's `default` user.
        ...profileCardRows(config, view.settings, 'default')
      }
    };
  }
  return {
    type: 'database',
    data: {
      dbName: redisDatabaseLabel(item.locator.database),
      connectionName,
      ...(isCounted(item, facts) ? { collectionCount: item.metadata.keys } : {}),
      childNoun: { one: 'key', many: 'keys' },
      suggestions: []
    }
  };
}

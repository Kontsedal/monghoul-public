/**
 * Whether a menu's target is still in the sidebar. `sidebar.menu.ts` builds a menu, and this
 * module checks that its row is still there.
 */

import type { SqlMenuTarget } from '../providerTrees/sidebar.sqlTrees';
import type { ContextMenuTarget } from '../sidebar.types';
import { isClickhouseTarget } from './sidebar.clickhouseMenu';
import { isPostgresqlTarget } from './sidebar.postgresqlMenu';
import { isRedisTarget } from './sidebar.redisMenu';
import { isSqliteTarget } from './sidebar.sqliteMenu';

/** The tree's view of one connection, as much of it as the liveness check reads. */
interface LiveConnection {
  id: string;
  databases?: readonly {
    name: string;
    collections?: readonly { name: string; indexes?: readonly { name?: string }[] }[];
  }[];
}

/**
 * Whether a menu's target is still in the sidebar. A tree row's target is there while
 * its connection, database, collection and index are in the tree's data; a pinned row's while
 * the pin and its connection are. A target that goes closes its menu, and its rows dispatch
 * nothing.
 */
export function isMenuTargetLive(
  target: ContextMenuTarget,
  connections: readonly LiveConnection[],
  isPinned: (connectionId: string, dbName: string, collectionName: string) => boolean,
  /** A favorite's row is there while the favorite is. */
  hasFavorite: (favoriteId: string) => boolean = () => true,
  /** A SQL target's check; none is live without it. */
  isSqlLive: (target: SqlMenuTarget) => boolean = () => false
): boolean {
  if (target.type === 'favorite') return hasFavorite(target.favoriteId);
  // The tree draws a hidden row while its container has hidden children; the menu follows it.
  if (target.type === 'hiddenRow') return true;
  if (
    isPostgresqlTarget(target) ||
    isClickhouseTarget(target) ||
    isSqliteTarget(target) ||
    isRedisTarget(target)
  ) {
    return isSqlLive(target);
  }
  const connection = connections.find((c) => c.id === target.connectionId);
  if (!connection) return false;
  if (target.type === 'connection') return true;
  if (target.type === 'collection' && target.pinned) {
    return isPinned(target.connectionId, target.dbName, target.collectionName);
  }
  const database = connection.databases?.find((db) => db.name === target.dbName);
  if (!database) return false;
  if (target.type === 'database') return true;
  const collection = database.collections?.find((c) => c.name === target.collectionName);
  if (!collection) return false;
  if (target.type !== 'index') return true;
  return collection.indexes?.some((index) => index.name === target.indexName) === true;
}

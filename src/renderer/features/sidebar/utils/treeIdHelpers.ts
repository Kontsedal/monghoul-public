import type { TreeConnection } from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog';
import { decodeTreeId } from '@renderer/utils/treeIds';
import { isCollectionId, parseCollectionChildId } from '@shared/tree/treeChildIds';
import type { ContextMenuTarget } from '../sidebar.types';
import { hiddenRowParentId, isHiddenRowId } from './hiddenRowIds';
import { isStatusRowId, statusRowParentId } from './statusRowIds';

export { isStatusRowId, statusRowId, statusRowParentId } from './statusRowIds';

/**
 * Returns true if the ID is a collection's own row. A row under a collection (indexes, schema,
 * validation, an index) has a prefix before the collection's ID (`@shared/tree/treeChildIds`), so a
 * collection named `x:schema` is a collection here.
 */
export function isCollectionLeafId(id: string): boolean {
  return isCollectionId(id);
}

/** The list a status line or a hidden row is about: its container's. Any other row is its own. */
export const ownerRowOf = (itemId: string): string =>
  isStatusRowId(itemId)
    ? statusRowParentId(itemId)
    : isHiddenRowId(itemId)
      ? hiddenRowParentId(itemId)
      : itemId;

/**
 * Resolve a tree item ID + connections data into a ContextMenuTarget.
 * Pure function — no React hooks or side effects.
 */
export function resolveContextMenuTarget(
  itemId: string,
  connections: readonly Pick<TreeConnection, 'id' | 'name' | 'databases'>[]
): ContextMenuTarget | null {
  if (itemId.startsWith('connection:')) {
    const connectionId = itemId.replace('connection:', '');
    const connection = connections.find((c) => c.id === connectionId);
    if (!connection) return null;
    return { type: 'connection', connectionId, connectionName: connection.name };
  }

  if (itemId.startsWith('db:')) {
    const decoded = decodeTreeId(itemId, 'db');
    const connectionId = decoded[0]!;
    const dbName = decoded[1]!;
    const connection = connections.find((c) => c.id === connectionId);
    const database = connection?.databases.find((db) => db.name === dbName);
    const sizeStats = database?.sizeStats;
    return {
      type: 'database',
      connectionId,
      dbName,
      sizeStats: sizeStats
        ? {
            dataSize: sizeStats.dataSize,
            storageSize: sizeStats.storageSize,
            indexSize: sizeStats.indexSize,
            calculatedAt: sizeStats.calculatedAt
          }
        : undefined
    };
  }

  const child = parseCollectionChildId(itemId);
  if (child) {
    const decoded = decodeTreeId(child.collectionId, 'collection');
    const connectionId = decoded[0]!;
    const dbName = decoded[1]!;
    const collectionName = decoded[2]!;
    if (child.kind !== 'index') return { type: child.kind, connectionId, dbName, collectionName };
    const connection = connections.find((c) => c.id === connectionId);
    const database = connection?.databases.find((db) => db.name === dbName);
    const collection = database?.collections?.find((c) => c.name === collectionName);
    const index = collection?.indexes?.find((i) => (i.name || '') === child.indexName);
    if (!index) return null;
    return {
      type: 'index',
      connectionId,
      dbName,
      collectionName,
      indexName: index.name || ''
    };
  }

  if (isCollectionLeafId(itemId)) {
    const decoded = decodeTreeId(itemId, 'collection');
    const connectionId = decoded[0]!;
    const dbName = decoded[1]!;
    const collectionName = decoded[2]!;
    const connection = connections.find((c) => c.id === connectionId);
    const database = connection?.databases.find((db) => db.name === dbName);
    const collection = database?.collections?.find((c) => c.name === collectionName);
    return {
      type: 'collection',
      connectionId,
      dbName,
      collectionName,
      schema: collection?.schema
        ? {
            sampleSize: collection.schema.sampleSize,
            analyzedAt: collection.schema.analyzedAt
          }
        : undefined,
      sizeStats: collection?.sizeStats
        ? {
            dataSize: collection.sizeStats.dataSize,
            storageSize: collection.sizeStats.storageSize,
            documentCount: collection.sizeStats.documentCount,
            avgDocumentSize: collection.sizeStats.avgDocumentSize,
            totalIndexSize: collection.sizeStats.totalIndexSize,
            calculatedAt: collection.sizeStats.calculatedAt
          }
        : undefined
    };
  }

  return null;
}

/**
 * Resolve a drag target ID to the connection/db it refers to.
 * Returns { connectionId, dbName? } or null if not a valid copy target.
 */
export function resolveDragCopyTarget(
  overId: string
): { connectionId: string; dbName?: string } | null {
  if (overId.startsWith('db:')) {
    const decoded = decodeTreeId(overId, 'db');
    const connectionId = decoded[0]!;
    const dbName = decoded[1]!;
    return { connectionId, dbName };
  }
  if (overId.startsWith('connection:')) {
    return { connectionId: overId.replace('connection:', '') };
  }
  if (isCollectionLeafId(overId)) {
    const decoded = decodeTreeId(overId, 'collection');
    const connectionId = decoded[0]!;
    const dbName = decoded[1]!;
    return { connectionId, dbName };
  }
  return null;
}

/**
 * What a drag that STARTED on a copyable row is carrying. A union rather than one shape with an
 * optional name, so the branch that opens the collection modal cannot forget which it has.
 */
export type DragCopySource =
  | { kind: 'collection'; connectionId: string; dbName: string; collectionName: string }
  | { kind: 'database'; connectionId: string; dbName: string };

/** The dragged row, decoded — a collection leaf or a database, and nothing else. */
export function resolveDragCopySource(activeId: string): DragCopySource | null {
  if (isCollectionLeafId(activeId)) {
    const decoded = decodeTreeId(activeId, 'collection');
    return {
      kind: 'collection',
      connectionId: decoded[0]!,
      dbName: decoded[1]!,
      collectionName: decoded[2]!
    };
  }
  if (activeId.startsWith('db:')) {
    const decoded = decodeTreeId(activeId, 'db');
    return { kind: 'database', connectionId: decoded[0]!, dbName: decoded[1]! };
  }
  return null;
}

/**
 * Where dropping `activeId` on `overId` would copy to, or `null` when the drop would do nothing.
 * The tree (drawing a target) and `onDragEnd` (opening the copy modal) both ask this one function,
 * so nothing lights up that would then swallow the drop. The source is excluded: a collection needs
 * another connection or database, a database another connection.
 */
export function resolveDragCopyDestination(
  activeId: string,
  overId: string
): { connectionId: string; dbName?: string } | null {
  const source = resolveDragCopySource(activeId);
  if (!source) return null;
  const target = resolveDragCopyTarget(overId);
  if (!target) return null;
  if (target.connectionId !== source.connectionId) return target;
  if (source.kind === 'collection' && target.dbName && target.dbName !== source.dbName) {
    return target;
  }
  return null;
}

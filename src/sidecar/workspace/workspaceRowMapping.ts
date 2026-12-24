import { DEFAULT_DETACHED_WINDOW_BOUNDS } from '@shared/detachedWindow';
import { decodeStoredResult } from '@shared/providers/mongodb/mongoResult';
import { isKnownTabPayload } from '@shared/providers/mongodb/mongoTabPayload';
import type { LayoutNode, QueryTab, Tab, WindowBounds } from '@shared/types';
import { logger } from '../platform/logger';
import { decodeRedisResult } from '../providers/redis/run/redisResultSchema';
import { decodeSqlResult } from '../providers/sql/run/sqlResultCodecs';
import { layoutNodeSchema, windowBoundsSchema } from '../schema/schemas';
import { decodeProviderTabData } from './tabs/providerTabData';
import { decodeRedisTabData } from './tabs/redisTabData';
import { decodeTabData, unavailableQueryData, unknownKindData } from './tabs/tabRowDecoder';

/**
 * What `rowToTab` needs off a `tabs` row.
 *
 * A STRUCTURAL subset rather than `typeof schema.tabs.$inferSelect`, because the five call sites
 * select different column sets and one of them joins the `tabResults` relation. Naming the six
 * fields the conversion actually reads is what lets every caller pass its own row shape without
 * an `any`.
 */
export interface TabRow {
  id: string;
  type: string;
  title: string;
  order: number;
  favoriteId?: string | null;
  data: unknown;
  result?: { result?: unknown } | null;
}

/**
 * The two NOT NULL JSON columns on the boot path, decoded rather than asserted. `workspace.layout`
 * and `detached_windows.bounds` are `jsonColumn(...)`, which reads unparseable JSON as `null`
 * (`platform/storage/jsonColumn.ts`), and a cast would only move the crash. Both are parsed with
 * the workspace router's write schemas (`schema/schemas.ts`) and fall back to a usable default. The
 * layout default is the fresh-install one (`storage/defaultWorkspace.ts`) pointing at a panel that
 * exists, or an empty split when there is none, so the next tab creates a panel. Both log what they
 * dropped.
 */
export function decodeLayout(value: unknown): LayoutNode {
  const parsed = layoutNodeSchema.safeParse(value);
  if (parsed.success) return parsed.data;

  logger.warn(
    { issues: parsed.error.issues.length },
    'Workspace layout did not validate; falling back to an empty layout'
  );
  return { type: 'split', direction: 'horizontal', children: [], sizes: [] };
}

export function decodeWindowBounds(windowId: string, value: unknown): WindowBounds {
  const parsed = windowBoundsSchema.safeParse(value);
  if (parsed.success) return parsed.data;

  logger.warn({ windowId }, 'Detached-window bounds did not validate; using the default bounds');
  return { ...DEFAULT_DETACHED_WINDOW_BOUNDS };
}

/**
 * Re-exported for `WorkspaceModel.detachTab`. The renderer opens a new detached window at the same
 * size, so both read `detachedWindow.ts`.
 */
export { DEFAULT_DETACHED_WINDOW_BOUNDS };

/** Workspace, panels, tabs and detached windows in SQLite. */

export function rowToTab(row: TabRow, panelId?: string): Tab {
  const base = {
    id: row.id,
    title: row.title,
    order: row.order,
    active: false, // Active state is derived from panel's activeTabId
    panelId
  };

  // From the joined `tabResults` relation, when the caller loaded it.
  //
  // Not validated field by field, unlike `data`: this column holds the entire result, every
  // document a query returned, so a validator on each workspace read would cost more than the
  // corruption it could find. Only its payload version is checked: a version
  // this build does not know reads as an unavailable result, and the row stays as it is.
  const result = decodeStoredResult(row.result?.result) as QueryTab['result'];
  const favoriteId = row.favoriteId || undefined;

  switch (row.type) {
    case 'query': {
      // A newer build's payload: no result, no connection, the stored code.
      if (!isKnownTabPayload(row.data)) {
        return { ...base, type: 'query', ...unavailableQueryData(row.data), favoriteId };
      }
      const data = decodeTabData('query', row.data, row.id);
      return { ...base, type: 'query', ...data, result, favoriteId };
    }
    case 'markdown': {
      const data = decodeTabData('markdown', row.data, row.id);
      return { ...base, type: 'markdown', ...data, favoriteId };
    }
    case 'cluster-monitor': {
      const data = decodeTabData('cluster-monitor', row.data, row.id);
      return { ...base, type: 'cluster-monitor', ...data };
    }
    case 'user-management': {
      const data = decodeTabData('user-management', row.data, row.id);
      return { ...base, type: 'user-management', ...data };
    }
    case 'database-map': {
      const data = decodeTabData('database-map', row.data, row.id);
      return { ...base, type: 'database-map', ...data };
    }
    case 'json-viewer': {
      const data = decodeTabData('json-viewer', row.data, row.id);
      return { ...base, type: 'json-viewer', ...data };
    }
    case 'provider-query': {
      // An unreadable payload reads as `unavailable` with its source.
      const data = decodeProviderTabData(row.data, row.id);
      // The stored result reads as unavailable when this build cannot show it.
      const providerResult = decodeSqlResult(row.result?.result);
      return {
        ...base,
        type: 'provider-query',
        ...data,
        favoriteId,
        ...(providerResult ? { result: providerResult } : {})
      };
    }
    case 'redis': {
      // The key browser or the console; an unreadable payload reads as
      // `unavailable` with its text, and a stored result this build cannot show as unavailable.
      const data = decodeRedisTabData(row.data, row.id);
      const redisResult = decodeRedisResult(row.result?.result);
      return {
        ...base,
        type: 'redis',
        ...data,
        // A console linked to its favorite.
        ...(favoriteId ? { favoriteId } : {}),
        ...(redisResult ? { result: redisResult } : {})
      };
    }
    default: {
      // A kind a future build writes that this one does not know: a viewer of its stored payload.
      // The row keeps its kind; a viewer writes nothing to `data`.
      return { ...base, type: 'json-viewer', ...unknownKindData(row.data) };
    }
  }
}

/** Whether a tab kind can link to a favorite: its row writes `favorite_id`. */
export function tabHasFavoriteLink(type: string): boolean {
  return type === 'query' || type === 'markdown' || type === 'provider-query' || type === 'redis';
}

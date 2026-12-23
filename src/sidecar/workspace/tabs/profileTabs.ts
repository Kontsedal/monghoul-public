/**
 * The tab rows of one profile, by type: what a profile delete closes, and the
 * rows it then removes.
 */
import type { TabType } from '@shared/tabTypes';
import { and, inArray, isNull, sql } from 'drizzle-orm';
import type { DrizzleDB } from '../../platform/storage/database';
import * as schema from '../../platform/storage/schema';

/**
 * The open tabs of the given types whose `data.connectionId` is the profile, with their panel:
 * `null` for a detached tab.
 */
export async function openTabsOfProfile(
  db: DrizzleDB,
  connectionId: string,
  types: readonly TabType[]
): Promise<{ id: string; panelId: string | null }[]> {
  return db
    .select({ id: schema.tabs.id, panelId: schema.tabs.panelId })
    .from(schema.tabs)
    .where(
      and(
        sql`json_extract(${schema.tabs.data}, '$.connectionId') = ${connectionId}`,
        isNull(schema.tabs.closedAt),
        inArray(schema.tabs.type, [...types])
      )
    )
    .all();
}

/**
 * Delete every row, open or closed, of the given types whose `data.connectionId` is the profile:
 * a monitor, user-management or map tab cannot work without its profile, so a deleted profile's
 * tabs of these types leave the closed-tab list too. Answers how many rows went.
 *
 * A panel whose `activeTabId` names a deleted row gets no active tab, in the same transaction.
 * That happens when the close of an open tab failed before the delete.
 */
export async function deleteTabsOfProfile(
  db: DrizzleDB,
  connectionId: string,
  types: readonly TabType[]
): Promise<number> {
  return db.transaction((tx) => {
    const rows = tx
      .delete(schema.tabs)
      .where(
        and(
          sql`json_extract(${schema.tabs.data}, '$.connectionId') = ${connectionId}`,
          inArray(schema.tabs.type, [...types])
        )
      )
      .returning({ id: schema.tabs.id })
      .all();
    if (rows.length > 0) {
      tx.update(schema.panels)
        .set({ activeTabId: null, updatedAt: new Date() })
        .where(
          inArray(
            schema.panels.activeTabId,
            rows.map((r) => r.id)
          )
        )
        .run();
    }
    return rows.length;
  });
}

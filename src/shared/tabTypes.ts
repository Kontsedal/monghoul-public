/**
 * Every tab type, once.
 *
 * `TabType`, the Drizzle enum on `tabs.type` (`src/sidecar/platform/storage/schema.ts`) and the raw
 * `CHECK` on the same column (`src/sidecar/platform/storage/tabsTable.ts`) all read this tuple, so a
 * type added to one cannot be missing from the others and fail to save. The CHECK also takes the
 * kinds the store holds before the app has them (`STORAGE_ONLY_TAB_TYPES`).
 *
 * `redis` goes last, so the head CHECK text equals the one stage `sn05-redis-tab-type` writes. A
 * `redis` tab holds both Redis views: the key browser and the console.
 *
 * A value added here needs a new migration stage that rebuilds the tabs table with
 * `rebuildTable.ts`, because SQLite cannot alter a `CHECK`: a fresh install gets the new `CHECK`
 * from the head schema, and an upgraded store only through that stage. `freshSchema.unit.test.ts`
 * fails until the stage exists.
 */
export const TAB_TYPES = [
  'query',
  'markdown',
  'json-viewer',
  'cluster-monitor',
  'user-management',
  'database-map',
  'provider-query',
  'redis'
] as const;

export type TabType = (typeof TAB_TYPES)[number];

/** The fields every tab has (`Tab` in `types.ts`). */
export type BaseTab = {
  id: string;
  type: TabType;
  title: string;
  /** Panel this tab belongs to (undefined for detached windows) */
  panelId?: string;
  /** Window ID if tab is in a detached window */
  windowId?: string;
  order: number;
  active: boolean;
};

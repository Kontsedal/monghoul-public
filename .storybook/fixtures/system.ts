/**
 * Preferences, themes, and the sidebar's own persisted lists.
 *
 * ## Themes come from the app's own built-ins
 *
 * `getBuiltInThemes()` is what the app ships and what the theme toolbar lists. Copying a palette
 * in here would mean stories could look right against colours the app does not have.
 */

import { encodeTreeId } from '@renderer/utils/treeIds';
import { getBuiltInThemes, getDefaultTheme } from '@shared/theme/defaults';
import { collectionChildId, indexRowId } from '@shared/tree/treeChildIds';

/**
 * Tree node ids, built by the production encoder (`encodeTreeId`) rather than spelled by hand: the
 * ids hold an ASCII Record Separator, and a stale hand-written id never matches, which would leave
 * every scene's connection tree collapsed.
 */
export const treeNode = {
  connection: (connectionId: string): string => encodeTreeId('connection', connectionId),
  db: (connectionId: string, dbName: string): string => encodeTreeId('db', connectionId, dbName),
  collection: (connectionId: string, dbName: string, collectionName: string): string =>
    encodeTreeId('collection', connectionId, dbName, collectionName),
  /** A collection's `indexes` row, through the codec the sidebar builds it with. */
  indexes: (connectionId: string, dbName: string, collectionName: string): string =>
    collectionChildId('indexes', encodeTreeId('collection', connectionId, dbName, collectionName)),
  /** The row of the index named `indexName` in a collection's list. */
  index: (
    connectionId: string,
    dbName: string,
    collectionName: string,
    indexName: string
  ): string =>
    indexRowId(encodeTreeId('collection', connectionId, dbName, collectionName), indexName)
};

/**
 * `sidebarVisible` is the field that matters most here. The root seeds visibility from this read
 * exactly once; `undefined` latches `false`, and every story would render with no sidebar.
 *
 * `expandedTreeItems` is deliberately EMPTY. A base state that expands the tree expands it in all
 * ~110 app-level scenes at once, which is a decision about every screenshot rather than about the
 * few scenes whose subject is the tree; those opt in with `treeNode` above.
 */
export const UI_STATE = {
  sidebarWidth: 21,
  sidebarVisible: true,
  expandedTreeItems: [] as string[],
  collapsedSections: { favorites: false, pinned: false, connections: false }
};

export const FEATURE_VISIBILITY: Record<string, boolean> = {};
export const KEYBINDING_OVERRIDES: Record<string, string[] | null> = {};

type ThemeRow = {
  id: string;
  name: string;
  config: Record<string, unknown>;
  isBuiltIn: boolean | null;
  createdAt: Date;
  updatedAt: Date;
};

const EPOCH = new Date(0);

function themeRow(config: ReturnType<typeof getDefaultTheme>): ThemeRow {
  return {
    id: config.id,
    name: config.name,
    config: config as unknown as Record<string, unknown>,
    isBuiltIn: true,
    createdAt: EPOCH,
    updatedAt: EPOCH
  };
}

const BUILT_IN_THEMES = getBuiltInThemes();
export const THEME_ROWS: ThemeRow[] = BUILT_IN_THEMES.map(themeRow);

/** The row `themes.getActive` answers with, for whichever theme a story is showing. */
export function activeTheme(themeId: string): ThemeRow {
  return themeRow(getDefaultTheme(themeId));
}

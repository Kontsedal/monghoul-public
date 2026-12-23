/**
 * The README's hero: the window a visitor sees first, with work open on several engines at once.
 *
 * It reuses the tabs other scenes already show, so the picture changes when they change. Left: the
 * MongoDB find with a completion open (`HERO`), and behind it a ClickHouse plan and a Redis key
 * browser. Right: a PostgreSQL result as a chart, and behind it a SQLite draft.
 */

import type { Tab } from '@shared/types';
import { panel, type WorkspaceFixture, workspace } from './workspace';
import { HERO } from './workspaces';
import { CLICKHOUSE_DRAFT_PLAN_PRUNED } from './workspacesClickhouse';
import { POSTGRESQL_DRAFT_CHART } from './workspacesPostgresql';
import { REDIS_KEYS } from './workspacesRedis';
import { SQLITE_DRAFT_VALUES } from './workspacesSqlite';

/** The tab of a one-tab workspace. `workspace()` below sets its panel, order and active flag. */
function onlyTab(fixture: WorkspaceFixture): Tab {
  const [tab, ...rest] = fixture.tabs;
  if (!tab || rest.length > 0) throw new Error('the fixture is not one tab');
  return tab;
}

/**
 * `HERO`'s find, with its result in the tree view. Five rows in the table fill a third of the
 * panel and leave the rest of the grid empty; the tree opens the first document's fields.
 */
function heroTab(): Tab {
  const tab = onlyTab(HERO);
  if (tab.type !== 'query') throw new Error('HERO is a query tab');
  return { ...tab, viewType: 'tree', editorSplitSize: 40 };
}

export const README_HERO = workspace(
  [
    panel('panel-left', [heroTab(), onlyTab(CLICKHOUSE_DRAFT_PLAN_PRUNED), onlyTab(REDIS_KEYS)]),
    panel('panel-right', [onlyTab(POSTGRESQL_DRAFT_CHART), onlyTab(SQLITE_DRAFT_VALUES)])
  ],
  { direction: 'horizontal', sizes: [56, 44] }
);

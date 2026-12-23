/**
 * The workspaces of the scenes that show M06's changed workflows: a query tab
 * whose connection is gone, a stopped auto-run, and a result with its source stamp, which turns
 * the result menus' write rows on.
 */

import type { Tab } from '@shared/types';
import { ORDERS } from './documents';
import {
  failed,
  ixscan,
  markdownTab,
  panel,
  queryTab,
  result,
  type WorkspaceFixture,
  workspace
} from './workspace';

const ORDERS_QUERY = "db.orders.find({ status: { $ne: 'cancelled' } }).sort({ placedAt: -1 })";

/**
 * A query tab whose connection was deleted: the "Connection unavailable" bar over its kept code
 * and last result. The id is in no profile of the world.
 */
export const UNAVAILABLE_CONNECTION = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · find',
      code: ORDERS_QUERY,
      connectionId: 'conn-deleted',
      dbName: 'shop',
      viewType: 'table',
      result: result(ORDERS, { collectionName: 'orders' })
    })
  ])
]);

/**
 * An auto-run that stopped before a write: the prompt with its Run button, in place of an error.
 * The text is the executor's own (`mongoQueryExecutor.ts`).
 */
export const AUTO_RUN_STOPPED = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · archive',
      code: "db.orders.find({ status: 'shipped' }).limit(20)\ndb.orders.deleteMany({ archived: true })",
      dbName: 'shop',
      result: {
        ...failed(
          'Auto-run stopped before a command that can change data. Press Run to run the query.'
        ),
        autoRunStopped: true
      }
    })
  ])
]);

/**
 * Orders on Staging with the source stamp a run gives a result: the
 * profile, the database, the run, the revision and stored documents. Staging has no write
 * protection, so the result menus offer their write rows.
 */
function ordersOnStaging(stamped: boolean) {
  return workspace([
    panel('panel-main', [
      queryTab({
        title: 'orders · find',
        code: ORDERS_QUERY,
        connectionId: 'conn-staging',
        dbName: 'shop',
        viewType: 'table',
        result: result(ORDERS, {
          collectionName: 'orders',
          explainStats: ixscan('status_1', ORDERS.length),
          ...(stamped
            ? {
                source: {
                  connectionId: 'conn-staging',
                  database: 'shop',
                  operationId: 'op-staging-orders',
                  configRevision: 1,
                  documents: true
                }
              }
            : { source: undefined })
        })
      })
    ])
  ]);
}

export const ORDERS_WITH_SOURCE = ordersOnStaging(true);

/** The same result with no stamp, as one stored before 2.0 reads: its write rows say why not. */
export const ORDERS_WITHOUT_SOURCE = ordersOnStaging(false);

/**
 * A workspace whose `tab` is in its own window: the tab is in no panel,
 * the shell has its window row, and `tab.get` answers it by id. A detached window's root reads
 * exactly these three (`detached.controller.ts`).
 */
export function detachedWorkspace(tab: Tab): WorkspaceFixture {
  const base = workspace([
    panel('panel-main', [markdownTab({ title: 'Release notes', content: '# 2.0' })])
  ]);
  return {
    ...base,
    shell: {
      ...base.shell,
      windows: [...base.shell.windows, { id: 'win-detached-1', type: 'detached', tabId: tab.id }]
    },
    tabs: [...base.tabs, tab],
    byId: { ...base.byId, [tab.id]: tab }
  };
}

/** The detached window's query tab: orders on Staging, stamped, in the table view. */
export const DETACHED_ORDERS_TAB = queryTab({
  title: 'orders · find',
  code: ORDERS_QUERY,
  connectionId: 'conn-staging',
  dbName: 'shop',
  viewType: 'table',
  active: true,
  result: result(ORDERS, {
    collectionName: 'orders',
    source: {
      connectionId: 'conn-staging',
      database: 'shop',
      operationId: 'op-detached-orders',
      configRevision: 1,
      documents: true
    }
  })
});

/** The same tab after its connection was deleted. */
export const DETACHED_UNAVAILABLE_TAB = queryTab({
  title: 'orders · find',
  code: ORDERS_QUERY,
  connectionId: 'conn-deleted',
  dbName: 'shop',
  viewType: 'table',
  active: true,
  result: result(ORDERS, { collectionName: 'orders' })
});

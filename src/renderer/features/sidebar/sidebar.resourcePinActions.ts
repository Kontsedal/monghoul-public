/**
 * What the Pinned section's SQL rows do: a pin's
 * menu, and a click. The controller spreads them into its API.
 */
import type { ReadSignal } from '@kontsedal/olas-core';
import type { ContextMenuActions } from './menu/sidebar.menu';
import { isRelation } from './menu/sidebar.postgresqlMenu';
import { pinnedResourceTarget } from './menu/sidebar.postgresqlMenuActions';
import type { SqlTrees } from './providerTrees/sidebar.sqlTrees';
import type { PinnedResource } from './sidebar.resourcePins';
import type { ContextMenuTarget } from './sidebar.targets';
import type { MenuPosition } from './sidebar.types';

export interface ResourcePinActionsCollaborators {
  resourcePins: ReadSignal<readonly PinnedResource[]>;
  sqlTrees: Pick<SqlTrees, 'profileOf'>;
  openMenu: (target: ContextMenuTarget, position: MenuPosition) => void;
  /** A getter: the controller builds the menu actions after these. */
  menuActions: () => ContextMenuActions;
}

export function createResourcePinActions(collaborators: ResourcePinActionsCollaborators) {
  const { resourcePins, sqlTrees, openMenu, menuActions } = collaborators;
  const targetOf = (pinId: string) => pinnedResourceTarget(pinId, resourcePins.peek(), sqlTrees);
  return {
    /** A SQL pin's menu. */
    onPinnedResourceContextMenu(pinId: string, position: MenuPosition): void {
      const target = targetOf(pinId);
      if (target) openMenu(target, position);
    },
    /**
     * A click on a PostgreSQL pin: a relation the cache still sees opens its draft, as a click on
     * a MongoDB pin opens a query tab; any other pin opens its details.
     * Every ClickHouse object can be browsed: its pin opens its draft, or its details when the
     * cache sees it gone. A database or a schema pin has no draft and no details: its
     * click reveals its row in the tree.
     */
    onOpenPinnedResource(pinId: string): void {
      const target = targetOf(pinId);
      const actions = menuActions();
      if (target?.type === 'clickhousePin' && target.locator.kind === 'database') {
        actions.clickhouse.reveal(target);
        return;
      }
      if (
        target?.type === 'postgresqlPin' &&
        (target.locator.kind === 'database' || target.locator.kind === 'schema')
      ) {
        actions.postgresql.reveal(target);
        return;
      }
      if (target?.type === 'clickhousePin') {
        if (target.unavailable) actions.clickhouse.openDetails(target);
        else actions.clickhouse.browse(target);
        return;
      }
      // A Redis pin is a key: the key browser opens with the key in its inspector.
      if (target?.type === 'redisPin') {
        actions.redis.browse(target);
        return;
      }
      if (target?.type === 'sqlitePin') {
        const { kind } = target.locator;
        if (!target.unavailable && (kind === 'table' || kind === 'view')) {
          actions.sqlite.browse(target);
        } else actions.sqlite.openDetails(target);
        return;
      }
      if (target?.type !== 'postgresqlPin') return;
      if (isRelation(target.locator) && !target.unavailable) actions.postgresql.browse(target);
      else actions.postgresql.openDetails(target);
    }
  };
}

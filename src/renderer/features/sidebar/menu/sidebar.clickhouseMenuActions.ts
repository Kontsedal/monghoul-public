/**
 * What the ClickHouse menu rows do, and the facts their menu reads:
 * PostgreSQL's handlers (`sidebar.postgresqlMenuActions.ts`) for ClickHouse's targets.
 *
 * Every handler closes the menu first and uses only its captured target. Refresh is the trees'
 * one `refresh`, which F5 calls too. Copy writes the backtick-quoted qualified name, and a
 * database's Copy Name its bare name, as MongoDB's does. A pin of an object that is gone keeps
 * Copy identifier, Unpin and, when its profile is there, Reveal. Open details opens
 * `clickhouse-resource-details`, and Browse the object's draft.
 */

import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { addClusterMonitorTab, openDatabaseMapTab } from '@renderer/data/writes/tabs';
import type { ClickhouseDetailsModalProps } from '@renderer/features/modals/catalog/clickhouseDetailsModal/clickhouseDetailsModal.controller';
import { openProviderDraft } from '@renderer/workspace/providers/openProviderDraft';
import { copySqlDdl } from '@renderer/workspace/providers/sql/copySqlDdl';
import { runSqlTreeAction } from '@renderer/workspace/providers/sql/sqlTreeActions';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import { clickhousePinId } from '@shared/providers/clickhouse/clickhouseNavigation';
import { qualifiedClickhouseName } from '@shared/providers/clickhouse/clickhouseQuote';
import type { SqlTrees } from '../providerTrees/sidebar.sqlTrees';
import type { PinnedResource } from '../sidebar.resourcePins';
import type { ClickhouseMenuTarget } from '../sidebar.targets';
import type { ConnectionMenuTarget } from '../sidebar.types';
import type { ClickhouseMenuActions } from './sidebar.clickhouseMenu';
import type { PostgresqlMenuInputs } from './sidebar.postgresqlMenu';

export interface ClickhouseMenuCollaborators {
  tree: Pick<SqlTrees, 'profileOf' | 'refresh' | 'revealOf' | 'isLive'>;
  resourcePins: ReadSignal<readonly PinnedResource[]>;
  unpinResource: (pinId: string) => Promise<void>;
  closeMenu: () => void;
  /** The shared profile rows (`profile.edit`, `profile.delete`), by the profile's ID. */
  editConnection: (target: ConnectionMenuTarget) => void;
  deleteConnection: (target: ConnectionMenuTarget) => void;
  expandedItems: ReadSignal<readonly string[]>;
  setExpandedItems: (ids: string[]) => void;
  expandItems: (ids: string[]) => void;
  setFocused: (id: string | null) => void;
}

export interface ClickhouseMenu {
  actions: ClickhouseMenuActions;
  /** The facts the target's menu reads when it opens. */
  inputsOf(target: ClickhouseMenuTarget): PostgresqlMenuInputs;
  /** Whether the target is still there: a row in the tree, a pin in the pin list. */
  isLive(target: ClickhouseMenuTarget): boolean;
}

export function createClickhouseMenu(
  ctx: Ctx,
  collaborators: ClickhouseMenuCollaborators
): ClickhouseMenu {
  const { tree, resourcePins, closeMenu } = collaborators;

  const connectionTarget = (target: { connectionId: string }): ConnectionMenuTarget => ({
    type: 'connection',
    connectionId: target.connectionId,
    connectionName: tree.profileOf(target.connectionId)?.name ?? ''
  });

  function copy(text: string): void {
    void ctx.deps.clipboard
      .writeText(text)
      .then(() => ctx.deps.toast.success('Copied to clipboard'))
      .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
  }

  async function unpin(pinId: string): Promise<void> {
    try {
      await collaborators.unpinResource(pinId);
    } catch (error) {
      ctx.deps.toast.error('Could not unpin', {
        detail: error instanceof Error ? error.message : String(error)
      });
    }
  }

  /** An object's locator, or null for a database pin. */
  const objectOf = (locator: ClickhouseLocator) => (locator.kind === 'database' ? null : locator);

  const actions: ClickhouseMenuActions = {
    openDetails(target) {
      closeMenu();
      const locator = objectOf(target.locator);
      if (!locator) return;
      const props: Omit<ClickhouseDetailsModalProps, 'modalId'> = {
        connectionId: target.connectionId,
        connectionName: tree.profileOf(target.connectionId)?.name ?? '',
        locator
      };
      ctx.deps.modals.openRegistry('clickhouse-resource-details', props);
    },
    openDatabaseMap(target) {
      closeMenu();
      const dbName = target.locator.database;
      void openDatabaseMapTab(ctx.deps.trpc, {
        connectionId: target.connectionId,
        dbName,
        title: `Map: ${dbName}`
      }).catch(() => {});
    },
    browse(target) {
      closeMenu();
      const locator = objectOf(target.locator);
      if (locator) void openProviderDraft(ctx.deps, target.connectionId, locator);
    },
    exportTable(target) {
      closeMenu();
      const locator = objectOf(target.locator);
      // A dictionary's rows come from its source.
      if (!locator || locator.kind === 'dictionary') return;
      ctx.deps.modals.openRegistry('export-collection', {
        connectionId: target.connectionId,
        dbName: locator.database,
        collectionName: locator.name,
        sql: { locator }
      });
    },
    importTable(target) {
      closeMenu();
      const { locator } = target;
      if (locator.kind !== 'table') return;
      ctx.deps.modals.openRegistry('import-into-collection', {
        connectionId: target.connectionId,
        dbName: locator.database,
        collectionName: locator.name,
        sql: { locator }
      });
    },
    generateData(target) {
      closeMenu();
      const { locator } = target;
      if (locator.kind !== 'table') return;
      ctx.deps.modals.openRegistry('generate-data', {
        connectionId: target.connectionId,
        dbName: locator.database,
        collectionName: locator.name,
        sql: { locator }
      });
    },
    exportDatabase(target) {
      closeMenu();
      ctx.deps.modals.openRegistry('export-database', {
        connectionId: target.connectionId,
        dbName: target.locator.database,
        sql: { providerId: 'clickhouse' }
      });
    },
    openSchema(target) {
      closeMenu();
      const locator = objectOf(target.locator);
      if (!locator || locator.kind === 'dictionary') return;
      ctx.deps.modals.openRegistry('analyze-schema', {
        connectionId: target.connectionId,
        dbName: locator.database,
        collectionName: locator.name,
        sql: { locator }
      });
    },
    truncate(target) {
      closeMenu();
      void runSqlTreeAction(ctx.deps, {
        connectionId: target.connectionId,
        action: 'truncate',
        locator: target.locator
      });
    },
    dropObject(target) {
      closeMenu();
      void runSqlTreeAction(ctx.deps, {
        connectionId: target.connectionId,
        action: 'drop',
        locator: target.locator
      });
    },
    rename(target) {
      closeMenu();
      const { locator } = target;
      ctx.deps.modals.openRegistry('rename-collection', {
        connectionId: target.connectionId,
        connectionName: tree.profileOf(target.connectionId)?.name ?? '',
        dbName: locator.database,
        currentCollectionName: locator.kind === 'database' ? locator.database : locator.name,
        sql: { locator }
      });
    },
    openClusterMonitor(target) {
      closeMenu();
      addClusterMonitorTab(ctx.deps.trpc, {
        connectionId: target.connectionId,
        title: `Monitor: ${target.connectionName}`
      }).catch(() => {});
    },
    editProfile(target) {
      collaborators.editConnection(connectionTarget(target));
    },
    deleteProfile(target) {
      collaborators.deleteConnection(connectionTarget(target));
    },
    refresh(target) {
      closeMenu();
      tree.refresh(target.rowId);
    },
    copyDdl(target) {
      closeMenu();
      const { connectionId, locator } = target;
      if (locator.kind === 'database') return;
      const profile = tree.profileOf(connectionId);
      void copySqlDdl(
        ctx.deps,
        { connectionId, providerId: 'clickhouse', locator },
        profile && { id: connectionId, ...profile }
      );
    },
    copyIdentifier(target) {
      closeMenu();
      const { locator } = target;
      copy(locator.kind === 'database' ? locator.database : qualifiedClickhouseName(locator));
    },
    pin(target) {
      closeMenu();
      void ctx.deps.trpc.providerCatalog.pin
        .mutate({ connectionId: target.connectionId, locator: target.locator })
        .catch((error: unknown) => {
          ctx.deps.toast.error('Could not pin', {
            detail: error instanceof Error ? error.message : String(error)
          });
        });
    },
    unpin(target) {
      closeMenu();
      void unpin(
        target.type === 'clickhousePin'
          ? target.pinId
          : clickhousePinId(target.connectionId, target.locator)
      );
    },
    reveal(target) {
      closeMenu();
      void tree
        .revealOf(target.connectionId, target.locator)
        .then((path) => {
          if ('hidden' in path) {
            ctx.deps.toast.info(`${target.displayName} is hidden in the tree`, {
              detail: `${path.hidden} Change it in the connection's options.`
            });
            return;
          }
          collaborators.expandItems(path.open);
          collaborators.setFocused(path.row);
        })
        .catch(() => {});
    }
  };

  return {
    actions,
    inputsOf(target) {
      return {
        // Tracked, so an open menu follows a pin from another window.
        pinIds: new Set(resourcePins.value.map((row) => row.id)),
        canReveal: tree.profileOf(target.connectionId) !== undefined
      };
    },
    isLive(target) {
      if (target.type === 'clickhousePin') {
        // The revision seen at open, as for every target.
        return tree.isLive(target) && resourcePins.peek().some((row) => row.id === target.pinId);
      }
      return tree.isLive(target);
    }
  };
}

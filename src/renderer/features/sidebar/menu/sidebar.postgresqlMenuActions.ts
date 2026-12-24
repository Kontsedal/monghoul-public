/**
 * What the PostgreSQL menu rows do, and the facts their menu reads.
 *
 * Every handler closes the menu first and uses only its captured target. Refresh is the tree's
 * one `refresh`, which F5 calls too. Copy writes `qualifiedName`, never a credential. A pin
 * of an object that is gone keeps Copy identifier, Unpin and, when its profile is there, Reveal;
 * Open details asks the server and shows its answer.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { addClusterMonitorTab, openDatabaseMapTab } from '@renderer/data/writes/tabs';
import { openProviderDraft } from '@renderer/workspace/providers/openProviderDraft';
import { copySqlDdl } from '@renderer/workspace/providers/sql/copySqlDdl';
import { runSqlTreeAction } from '@renderer/workspace/providers/sql/sqlTreeActions';
import { qualifiedName } from '@shared/providers/postgresql/postgresqlDescription';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { PostgresqlRelationLocator } from '@shared/providers/providerTab';
import type { SqlMenuTarget, SqlTrees } from '../providerTrees/sidebar.sqlTrees';
import type { PinnedResource } from '../sidebar.resourcePins';
import type { PostgresqlMenuTarget } from '../sidebar.targets';
import type { ConnectionMenuTarget } from '../sidebar.types';
import type { PostgresqlMenuActions, PostgresqlMenuInputs } from './sidebar.postgresqlMenu';
import { isRelation, postgresqlPinIdOf } from './sidebar.postgresqlMenu';

export interface PostgresqlMenuCollaborators {
  /** Every SQL engine's tree: a status row's Retry and Load more reach its own engine. */
  tree: Pick<SqlTrees, 'profileOf' | 'refresh' | 'loadMore' | 'revealOf' | 'isLive'>;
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

export interface PostgresqlMenu {
  actions: PostgresqlMenuActions;
  /** The facts the target's menu reads when it opens. */
  inputsOf(target: PostgresqlMenuTarget): PostgresqlMenuInputs;
  /** Whether the target is still there: a row in the tree, a pin in the pin list. */
  isLive(target: PostgresqlMenuTarget): boolean;
}

/** The props of the details modal (`postgresql-resource-details`). */
export interface PostgresqlDetailsProps {
  connectionId: string;
  connectionName: string;
  locator: Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>;
}

export function createPostgresqlMenu(
  ctx: Ctx,
  collaborators: PostgresqlMenuCollaborators
): PostgresqlMenu {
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

  function openDetails(connectionId: string, locator: PostgresqlLocator): void {
    if (locator.kind === 'database' || locator.kind === 'schema') return;
    const props: PostgresqlDetailsProps = {
      connectionId,
      connectionName: tree.profileOf(connectionId)?.name ?? '',
      locator
    };
    ctx.deps.modals.openRegistry('postgresql-resource-details', props);
  }

  async function pin(connectionId: string, locator: PostgresqlLocator): Promise<void> {
    try {
      await ctx.deps.trpc.providerCatalog.pin.mutate({ connectionId, locator });
    } catch (error) {
      ctx.deps.toast.error('Could not pin', {
        detail: error instanceof Error ? error.message : String(error)
      });
    }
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

  const actions: PostgresqlMenuActions = {
    editProfile(target) {
      collaborators.editConnection(connectionTarget(target));
    },
    deleteProfile(target) {
      collaborators.deleteConnection(connectionTarget(target));
    },
    /**
     * The Cluster Monitor tab of the connection, with MongoDB's title. The write
     * toasts a failure, so nothing is left to report here.
     */
    openClusterMonitor(target) {
      closeMenu();
      addClusterMonitorTab(ctx.deps.trpc, {
        connectionId: target.connectionId,
        title: `Monitor: ${target.connectionName}`
      }).catch(() => {});
    },
    refresh(target) {
      closeMenu();
      tree.refresh(target.rowId);
    },
    copyIdentifier(target) {
      closeMenu();
      // A database's Copy Name copies its bare name, as MongoDB's does; every other row copies
      // the quoted qualified name.
      copy(
        target.type === 'postgresqlDatabase'
          ? target.locator.database
          : qualifiedName(target.locator)
      );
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
    openDetails(target) {
      closeMenu();
      openDetails(target.connectionId, target.locator);
    },
    copyDdl(target) {
      closeMenu();
      const { connectionId, locator } = target;
      if (!isRelation(locator)) return;
      const profile = tree.profileOf(connectionId);
      void copySqlDdl(
        ctx.deps,
        { connectionId, providerId: 'postgresql', locator },
        profile && { id: connectionId, ...profile }
      );
    },
    browse(target) {
      closeMenu();
      if (!isRelation(target.locator)) return;
      void openProviderDraft(
        ctx.deps,
        target.connectionId,
        target.locator as PostgresqlRelationLocator
      );
    },
    exportTable(target) {
      closeMenu();
      if (!isRelation(target.locator)) return;
      const locator = target.locator as PostgresqlRelationLocator;
      ctx.deps.modals.openRegistry('export-collection', {
        connectionId: target.connectionId,
        dbName: locator.database,
        collectionName: `${locator.schema}.${locator.name}`,
        sql: { locator }
      });
    },
    importTable(target) {
      closeMenu();
      const locator = target.locator as PostgresqlRelationLocator;
      ctx.deps.modals.openRegistry('import-into-collection', {
        connectionId: target.connectionId,
        dbName: locator.database,
        collectionName: `${locator.schema}.${locator.name}`,
        sql: { locator }
      });
    },
    generateData(target) {
      closeMenu();
      const locator = target.locator as PostgresqlRelationLocator;
      ctx.deps.modals.openRegistry('generate-data', {
        connectionId: target.connectionId,
        dbName: locator.database,
        collectionName: `${locator.schema}.${locator.name}`,
        sql: { locator }
      });
    },
    exportDatabase(target) {
      closeMenu();
      ctx.deps.modals.openRegistry('export-database', {
        connectionId: target.connectionId,
        dbName: target.locator.database,
        sql: { providerId: 'postgresql' }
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
        currentCollectionName: 'name' in locator ? locator.name : locator.schema,
        sql: { locator }
      });
    },
    openSchema(target) {
      closeMenu();
      if (!isRelation(target.locator)) return;
      const locator = target.locator as PostgresqlRelationLocator;
      ctx.deps.modals.openRegistry('analyze-schema', {
        connectionId: target.connectionId,
        dbName: locator.database,
        collectionName: `${locator.schema}.${locator.name}`,
        sql: { locator }
      });
    },
    pin(target) {
      closeMenu();
      void pin(target.connectionId, target.locator);
    },
    unpin(target) {
      closeMenu();
      const pinId =
        target.type === 'postgresqlPin'
          ? target.pinId
          : postgresqlPinIdOf(target.connectionId, target.locator);
      void unpin(pinId);
    },
    collapse(target) {
      closeMenu();
      collaborators.setExpandedItems(
        collaborators.expandedItems.peek().filter((id) => id !== target.rowId)
      );
    },
    runStatus(target) {
      closeMenu();
      if (target.action === 'loadMore') tree.loadMore(target.listId);
      else tree.refresh(target.listId);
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
      if (target.type === 'postgresqlPin') {
        // The revision seen at open, as for every target.
        return tree.isLive(target) && resourcePins.peek().some((row) => row.id === target.pinId);
      }
      return tree.isLive(target);
    }
  };
}

/** A SQL pin's menu target, captured when its menu opens. */
export function pinnedResourceTarget(
  pinId: string,
  pins: readonly PinnedResource[],
  tree: Pick<SqlTrees, 'profileOf'>
): SqlMenuTarget | null {
  const pin = pins.find((row) => row.id === pinId);
  const profile = pin && tree.profileOf(pin.connectionId);
  if (!pin || !profile) return null;
  const base = {
    connectionId: pin.connectionId,
    configRevision: profile.configRevision,
    pinId,
    displayName: pin.displayName,
    unavailable: pin.unavailable
  };
  if (pin.providerId === 'clickhouse')
    return { ...base, type: 'clickhousePin', locator: pin.locator };
  if (pin.providerId === 'sqlite') return { ...base, type: 'sqlitePin', locator: pin.locator };
  if (pin.providerId === 'redis') {
    const { unavailable: _never, ...redis } = base;
    return { ...redis, type: 'redisPin', locator: pin.locator };
  }
  return { ...base, type: 'postgresqlPin', locator: pin.locator };
}

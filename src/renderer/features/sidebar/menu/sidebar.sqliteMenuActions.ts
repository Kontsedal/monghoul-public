/**
 * What the SQLite menu rows do, and the facts their menu reads, as
 * ClickHouse's handlers (`sidebar.clickhouseMenuActions.ts`) for SQLite's targets.
 *
 * Every handler closes the menu first and uses only its captured target. Refresh is the trees'
 * one `refresh`, which F5 calls too, and lists the file again. Copy Name writes the bare
 * name, and Copy DDL the CREATE text the file keeps. Browse opens a table's or a view's draft,
 * and Open Details the object's details window. A pin of an object that is gone keeps Copy Name,
 * Unpin and, when its profile is there, Reveal.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { openDatabaseMapTab } from '@renderer/data/writes/tabs';
import { openProviderDraft } from '@renderer/workspace/providers/openProviderDraft';
import { copySqlDdl } from '@renderer/workspace/providers/sql/copySqlDdl';
import { runSqlTreeAction } from '@renderer/workspace/providers/sql/sqlTreeActions';
import { sqlitePinId } from '@shared/providers/sqlite/sqliteNavigation';
import type { SqlTrees } from '../providerTrees/sidebar.sqlTrees';
import type { PinnedResource } from '../sidebar.resourcePins';
import type { SqliteMenuTarget } from '../sidebar.targets';
import type { ConnectionMenuTarget } from '../sidebar.types';
import type { PostgresqlMenuInputs } from './sidebar.postgresqlMenu';
import type { SqliteMenuActions } from './sidebar.sqliteMenu';

export interface SqliteMenuCollaborators {
  tree: Pick<SqlTrees, 'profileOf' | 'refresh' | 'isLive' | 'revealOf'>;
  resourcePins: ReadSignal<readonly PinnedResource[]>;
  unpinResource: (pinId: string) => Promise<void>;
  closeMenu: () => void;
  /** The shared profile rows (`profile.edit`, `profile.delete`), by the profile's ID. */
  editConnection: (target: ConnectionMenuTarget) => void;
  deleteConnection: (target: ConnectionMenuTarget) => void;
  expandItems: (ids: string[]) => void;
  setFocused: (id: string | null) => void;
}

export interface SqliteMenu {
  actions: SqliteMenuActions;
  /** The facts the target's menu reads when it opens. */
  inputsOf(target: SqliteMenuTarget): PostgresqlMenuInputs;
  /** Whether the target is still there: its row in the tree, a pin in the pin list. */
  isLive(target: SqliteMenuTarget): boolean;
}

export function createSqliteMenu(ctx: Ctx, collaborators: SqliteMenuCollaborators): SqliteMenu {
  const { tree, resourcePins, closeMenu } = collaborators;

  const connectionTarget = (target: { connectionId: string }): ConnectionMenuTarget => ({
    type: 'connection',
    connectionId: target.connectionId,
    connectionName: tree.profileOf(target.connectionId)?.name ?? ''
  });

  const actions: SqliteMenuActions = {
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
    copyIdentifier(target) {
      closeMenu();
      void ctx.deps.clipboard
        .writeText(target.locator.name)
        .then(() => ctx.deps.toast.success('Copied to clipboard'))
        .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
    },
    copyDdl(target) {
      closeMenu();
      const { connectionId, locator } = target;
      const profile = tree.profileOf(connectionId);
      void copySqlDdl(
        ctx.deps,
        { connectionId, providerId: 'sqlite', locator },
        profile && { id: connectionId, ...profile }
      );
    },
    openDetails(target) {
      closeMenu();
      ctx.deps.modals.openRegistry('sqlite-resource-details', {
        connectionId: target.connectionId,
        connectionName: tree.profileOf(target.connectionId)?.name ?? '',
        locator: target.locator
      });
    },
    browse(target) {
      closeMenu();
      const { locator } = target;
      if (locator.kind !== 'table' && locator.kind !== 'view') return;
      void openProviderDraft(ctx.deps, target.connectionId, { ...locator, kind: locator.kind });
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
    exportTable(target) {
      closeMenu();
      const { locator } = target;
      if (locator.kind !== 'table' && locator.kind !== 'view') return;
      ctx.deps.modals.openRegistry('export-collection', {
        connectionId: target.connectionId,
        dbName: 'main',
        collectionName: locator.name,
        sql: { locator: { ...locator, kind: locator.kind } }
      });
    },
    importTable(target) {
      closeMenu();
      const { locator } = target;
      if (locator.kind !== 'table') return;
      ctx.deps.modals.openRegistry('import-into-collection', {
        connectionId: target.connectionId,
        dbName: 'main',
        collectionName: locator.name,
        sql: { locator: { ...locator, kind: locator.kind } }
      });
    },
    generateData(target) {
      closeMenu();
      const { locator } = target;
      if (locator.kind !== 'table') return;
      ctx.deps.modals.openRegistry('generate-data', {
        connectionId: target.connectionId,
        dbName: 'main',
        collectionName: locator.name,
        sql: { locator: { ...locator, kind: locator.kind } }
      });
    },
    openSchema(target) {
      closeMenu();
      const { locator } = target;
      if (locator.kind !== 'table' && locator.kind !== 'view') return;
      ctx.deps.modals.openRegistry('analyze-schema', {
        connectionId: target.connectionId,
        dbName: 'main',
        collectionName: locator.name,
        sql: { locator: { ...locator, kind: locator.kind } }
      });
    },
    openDatabaseMap(target) {
      closeMenu();
      void openDatabaseMapTab(ctx.deps.trpc, {
        connectionId: target.connectionId,
        dbName: 'main',
        title: `Map: ${target.connectionName}`
      }).catch(() => {});
    },
    exportDatabase(target) {
      closeMenu();
      ctx.deps.modals.openRegistry('export-database', {
        connectionId: target.connectionId,
        dbName: 'main',
        sql: { providerId: 'sqlite' }
      });
    },
    rename(target) {
      closeMenu();
      ctx.deps.modals.openRegistry('rename-collection', {
        connectionId: target.connectionId,
        connectionName: tree.profileOf(target.connectionId)?.name ?? '',
        dbName: 'main',
        currentCollectionName: target.locator.name,
        sql: { locator: target.locator }
      });
    },
    pin(target) {
      closeMenu();
      void ctx.deps.trpc.providerCatalog.sqlitePin
        .mutate({ connectionId: target.connectionId, locator: target.locator })
        .catch((error: unknown) => {
          ctx.deps.toast.error('Could not pin', {
            detail: error instanceof Error ? error.message : String(error)
          });
        });
    },
    unpin(target) {
      closeMenu();
      const pinId =
        target.type === 'sqlitePin'
          ? target.pinId
          : sqlitePinId(target.connectionId, target.locator);
      void collaborators.unpinResource(pinId).catch((error: unknown) => {
        ctx.deps.toast.error('Could not unpin', {
          detail: error instanceof Error ? error.message : String(error)
        });
      });
    },
    reveal(target) {
      closeMenu();
      void tree
        .revealOf(target.connectionId, target.locator)
        .then((path) => {
          if ('hidden' in path) return;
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
      if (target.type === 'sqlitePin') {
        // The revision seen at open, as for every target.
        return tree.isLive(target) && resourcePins.peek().some((row) => row.id === target.pinId);
      }
      return tree.isLive(target);
    }
  };
}

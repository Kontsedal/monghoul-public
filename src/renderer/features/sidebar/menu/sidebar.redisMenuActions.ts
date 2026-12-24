/**
 * What the Redis menu rows do, and the facts their menu reads, as
 * SQLite's handlers (`sidebar.sqliteMenuActions.ts`) for Redis's targets.
 *
 * Every handler closes the menu first and uses only its captured target. Refresh is the trees' one
 * `refresh`, which F5 calls too, and lists the databases again. Copy Name writes a database's
 * index, or a pinned key as it is: its UTF-8 text, else its base64, and says which. The pin's
 * display name is cut and escaped, so it is never copied. Edit
 * and Delete Connection are the shared profile rows, by the profile's ID.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { addClusterMonitorTab } from '@renderer/data/writes/tabs';
import {
  forgetKeyNameCopy,
  noteKeyNameCopy
} from '@renderer/features/redis/keyActions/redisKeyClipboard';
import { openRedisBrowser } from '@renderer/workspace/providers/redis/openRedisBrowser';
import { redisCopyText } from '@shared/providers/redis/redisBytesText';
import type { SqlTrees } from '../providerTrees/sidebar.sqlTrees';
import type { PinnedResource } from '../sidebar.resourcePins';
import type { RedisMenuTarget } from '../sidebar.targets';
import type { ConnectionMenuTarget } from '../sidebar.types';
import type { PostgresqlMenuInputs } from './sidebar.postgresqlMenu';
import type { RedisMenuActions } from './sidebar.redisMenu';

export interface RedisMenuCollaborators {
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

export interface RedisMenu {
  actions: RedisMenuActions;
  /** The facts the target's menu reads when it opens. */
  inputsOf(target: RedisMenuTarget): PostgresqlMenuInputs;
  /** Whether the target is still there: its row in the tree, a pin in the pin list. */
  isLive(target: RedisMenuTarget): boolean;
}

export function createRedisMenu(ctx: Ctx, collaborators: RedisMenuCollaborators): RedisMenu {
  const { tree, resourcePins, closeMenu } = collaborators;

  const connectionTarget = (target: { connectionId: string }): ConnectionMenuTarget => ({
    type: 'connection',
    connectionId: target.connectionId,
    connectionName: tree.profileOf(target.connectionId)?.name ?? ''
  });

  const actions: RedisMenuActions = {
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
      const { locator } = target;
      const copy =
        locator.kind === 'key'
          ? redisCopyText(locator.key.base64)
          : { text: String(locator.database), base64: false };
      if (!copy) {
        ctx.deps.toast.info('The key is empty.');
        return;
      }
      void ctx.deps.clipboard
        .writeText(copy.text)
        .then(() => {
          // A key's raw name pastes into a key field as the same key.
          if (locator.kind === 'key' && !copy.base64) {
            noteKeyNameCopy(copy.text, locator.key.base64);
          } else forgetKeyNameCopy();
          ctx.deps.toast.success(
            copy.base64 ? 'Copied as base64: the key is not UTF-8 text' : 'Copied to clipboard'
          );
        })
        .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
    },
    browse(target) {
      closeMenu();
      const { connectionId, locator } = target;
      void openRedisBrowser(ctx.deps, {
        connectionId,
        database: locator.database,
        ...(locator.kind === 'key' ? { key: locator.key.base64 } : {})
      });
    },
    exportKeys(target) {
      closeMenu();
      const database = Number(target.locator.database);
      ctx.deps.modals.openRegistry('export-collection', {
        connectionId: target.connectionId,
        dbName: String(database),
        collectionName: `db${database}`,
        redis: { database, pattern: '*', type: '', source: 'sidebar' }
      });
    },
    importKeys(target) {
      closeMenu();
      const database = Number(target.locator.database);
      ctx.deps.modals.openRegistry('import-into-collection', {
        connectionId: target.connectionId,
        dbName: String(database),
        collectionName: `db${database}`,
        redis: { database }
      });
    },
    openClusterMonitor(target) {
      closeMenu();
      addClusterMonitorTab(ctx.deps.trpc, {
        connectionId: target.connectionId,
        title: `Monitor: ${target.connectionName}`
      }).catch(() => {});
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
    },
    unpin(target) {
      closeMenu();
      void collaborators.unpinResource(target.pinId).catch((error: unknown) => {
        ctx.deps.toast.error('Could not unpin', {
          detail: error instanceof Error ? error.message : String(error)
        });
      });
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
      if (target.type === 'redisPin') {
        // The revision seen at open, as for every target.
        return tree.isLive(target) && resourcePins.peek().some((row) => row.id === target.pinId);
      }
      return tree.isLive(target);
    }
  };
}

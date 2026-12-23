/**
 * The Redis rows' menus, `sidebar.sqliteMenu.ts`'s pattern for a tree of databases, from the
 * sidebar's one registry through its one `ActionMenu` (rechecking the target at the click). Status
 * rows use `catalogStatus`; entry rows have none. The root: Connect or Disconnect, Refresh
 * Databases, Refresh All, Cluster Monitor, then Edit and Delete Connection. A database: Browse
 * Keys, Export and Import Keys, Copy Name (the index, such as `0`), Refresh Databases. A pin: Open,
 * Copy Name, Unpin, Reveal in Connection Tree.
 */
import type { ActionMenu, ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import type { ContextMenuTarget, RedisMenuTarget } from '../sidebar.targets';
import type { SidebarTargetKind } from './sidebar.actions';
import { connectionRow, type PostgresqlMenuInputs } from './sidebar.postgresqlMenu';

type Of<K extends RedisMenuTarget['type']> = Extract<RedisMenuTarget, { type: K }>;

/** What a Redis menu row does; `sidebar.redisMenuActions.ts` implements it. */
export interface RedisMenuActions {
  editProfile(target: Of<'redisRoot'>): void;
  deleteProfile(target: Of<'redisRoot'>): void;
  /** The databases' listing: the same handler as F5. */
  refresh(target: Of<'redisRoot' | 'redisDatabase'>): void;
  /** A database's index, or a pinned key's text. */
  copyIdentifier(target: Of<'redisDatabase' | 'redisPin'>): void;
  unpin(target: Of<'redisPin'>): void;
  /** The database's key browser; a pin's opens with its key in the inspector. */
  browse(target: Of<'redisDatabase' | 'redisPin'>): void;
  /** A pin's database row in the tree. */
  reveal(target: Of<'redisPin'>): void;
  openClusterMonitor(target: Of<'redisRoot'>): void;
  /** The Export Keys window on the database, every key of any type. */
  exportKeys(target: Of<'redisDatabase'>): void;
  /** The import window on the database, for an Export keys file. */
  importKeys(target: Of<'redisDatabase'>): void;
}

const REDIS_KINDS: ReadonlySet<string> = new Set(['redisRoot', 'redisDatabase', 'redisPin']);

export function isRedisTarget(target: ContextMenuTarget): target is RedisMenuTarget {
  return REDIS_KINDS.has(target.type);
}

/** The menu of a Redis row, in the shared section order: copy, catalog, settings, destructive. */
export function redisMenuSections(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: RedisMenuTarget,
  inputs: PostgresqlMenuInputs
): ActionMenuSection[] {
  const refresh = (t: Of<'redisRoot' | 'redisDatabase'>) =>
    menu.row('catalog.refresh', t, {
      rowId: 'refresh',
      label: 'Refresh Databases',
      shortcut: 'F5'
    });
  const copyName = (t: Of<'redisDatabase' | 'redisPin'>) =>
    menu.row('catalog.copyIdentifier', t, { rowId: 'copy-name', label: 'Copy Name' });
  switch (target.type) {
    case 'redisRoot':
      return [
        // Connect or Disconnect first, with Refresh, as on every SQL root.
        {
          id: 'catalog',
          items: [
            connectionRow(menu, target, inputs),
            refresh(target),
            menu.row('catalog.refreshAll', target, { rowId: 'refresh-all', shortcut: 'Shift+F5' }),
            // The Cluster Monitor, as on the SQL roots. It links the INFO window.
            menu.row('clusterMonitor.open', target, { rowId: 'cluster-monitor' })
          ]
        },
        {
          id: 'settings',
          items: [menu.row('profile.edit', target, { rowId: 'edit' })]
        },
        { id: 'destructive', items: [menu.row('profile.delete', target, { rowId: 'delete' })] }
      ];
    case 'redisDatabase':
      return [
        { id: 'inspect', items: [menu.row('redis.keys.open', target, { rowId: 'browse' })] },
        {
          id: 'export',
          items: [
            menu.row('redis.keys.export', target, { rowId: 'export-keys' }),
            // A read-only connection's window says why it cannot start.
            menu.row('redis.keys.import', target, { rowId: 'import-keys' })
          ]
        },
        { id: 'copy', items: [copyName(target)] },
        { id: 'catalog', items: [refresh(target)] }
      ];
    case 'redisPin':
      return [
        {
          id: 'inspect',
          items: [menu.row('redis.keys.open', target, { rowId: 'open', label: 'Open' })]
        },
        {
          id: 'copy',
          items: [copyName(target), menu.row('pins.unpin', target, { rowId: 'unpin' })]
        },
        ...(inputs.canReveal
          ? [{ id: 'reveal', items: [menu.row('pins.revealInTree', target, { rowId: 'reveal' })] }]
          : [])
      ];
  }
}

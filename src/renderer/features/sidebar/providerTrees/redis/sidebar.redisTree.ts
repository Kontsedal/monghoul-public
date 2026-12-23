/**
 * The Redis part of the connection tree: each Redis profile's root row with its database rows,
 * and what an expand, a refresh, a status row's action or an entry row does on those rows. It
 * follows SQLite's (`sidebar.sqliteTree.ts`) with one listing a profile; `sidebar.sqlTrees.ts`
 * puts it in the engine list.
 *
 * A root and a database have a menu (`sidebar.redisMenu.ts`); an entry row has none. Browse keys
 * opens the database's key browser; Command console opens a new console tab.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import type { NavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import { openRedisBrowser } from '@renderer/workspace/providers/redis/openRedisBrowser';
import { openRedisConsole } from '@renderer/workspace/providers/redis/openRedisConsole';
import { isPostgresqlNavigationRowId } from '@shared/providers/postgresql/postgresqlNavigation';
import { REDIS_DISPLAY_NAME, REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { RedisDatabaseItem } from '@shared/providers/redis/redisCatalog';
import type { RedisLocator } from '@shared/providers/redis/redisLocator';
import { redisRevealPath } from '@shared/providers/redis/redisNavigation';
import type { PostgresqlMenuTarget, RedisMenuTarget } from '../../sidebar.targets';
import { isStatusRowId, statusRowParentId } from '../../utils/statusRowIds';
import { collectRowIds, type SqlRootRows, statusTargetOf } from '../sidebar.sqlRows';
import {
  isRedisNavigation,
  markRedisRefreshOnOpen,
  type RedisListingView,
  type RedisNavigationApi
} from './sidebar.redisNavigation';
import { buildRedisRoot } from './sidebar.redisRows';

/** A status row's target: every SQL engine's. */
type StatusTarget = Extract<PostgresqlMenuTarget, { type: 'catalogStatus' }>;

/** What a Redis row's hover card reads (`sidebar.redisPreview.ts`). */
export interface RedisPreviewRow {
  connectionId: string;
  connectionName: string;
  /** The listed database; absent for the root row. */
  item?: RedisDatabaseItem;
  /** The root's listing while it is open: the database count and the counts' facts. */
  listing: RedisListingView['listing'];
}

export interface RedisTree {
  /** Each Redis root with its rows, by the profile ID; a root the filter hides is absent. */
  readonly roots: ReadSignal<ReadonlyMap<string, SqlRootRows>>;
  /** How many Redis profiles the section holds, for its header count. */
  readonly profileCount: ReadSignal<number>;
  /** Whether a row is a Redis root, database or entry row, which the MongoDB handlers must skip. */
  owns(rowId: string): boolean;
  /** Whether a click on the row opens or closes it: a database row. */
  isExpandable(rowId: string): boolean;
  /** Refreshes the databases' listing from the root, a database, an entry or a status row. */
  refresh(rowId: string): boolean;
  /** Refresh All of a connection; false when its tree was never opened. */
  refreshAll(connectionId: string, quiet?: boolean): Promise<boolean>;
  /** The menu target of a row, captured when the menu opens; null for an entry row. */
  targetOf(rowId: string): RedisMenuTarget | StatusTarget | null;
  /** Whether the tree still holds a target's row at the revision it was captured at. */
  isLive(target: RedisMenuTarget | StatusTarget): boolean;
  profileOf(connectionId: string): { configRevision: number; name: string } | undefined;
  /** The root or the listed database of a hovered row, for its card; undefined for another. */
  previewRowOf(rowId: string): RedisPreviewRow | undefined;
  /** An entry row's action: the key browser, or a new console. True for an entry row. */
  openEntry(rowId: string): boolean;
  /** The connection of any of its rows, an entry row too (Shift+F5 on it). */
  connectionOf(rowId: string): string | undefined;
  revealOf(
    connectionId: string,
    locator: RedisLocator
  ): Promise<{ open: string[]; row: string } | { hidden: string }>;
}

export interface RedisTreeCollaborators {
  navigation: NavigationHost;
  searchTerm: ReadSignal<string>;
  /** Opens rows: a closed root's Refresh opens it. */
  expandItems?: (ids: string[]) => void;
  /** The statuses route: a profile is `online` while its connection is open. */
  connectionStatuses?: ReadSignal<Record<string, 'online' | 'offline'>>;
}

const PROFILE_PREFIX = 'connection:';
/** A note line's parent: the root's ID and `|note<n>` (`sidebar.redisRows.ts`). */
const NOTE = /\|note\d+$/;

export function createRedisTree(ctx: Ctx, collaborators: RedisTreeCollaborators): RedisTree {
  const { navigation, searchTerm, expandItems, connectionStatuses } = collaborators;
  const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
  const profiles = computed(() =>
    (summaries.data.value ?? []).filter(
      (row) => row.providerId === REDIS_PROVIDER_ID && row.availability !== 'unsupported'
    )
  );
  const members = computed<readonly RedisNavigationApi[]>(() =>
    navigation.members.value.filter(isRedisNavigation)
  );

  const roots = computed<ReadonlyMap<string, SqlRootRows>>(() => {
    const byProfile = new Map<string, SqlRootRows>();
    const term = searchTerm.value;
    const built = new Map(members.value.map((member) => [member.connectionId, member]));
    for (const profile of profiles.value) {
      const member = built.get(profile.id);
      const root = buildRedisRoot({
        connectionId: profile.id,
        name: profile.name,
        color: profile.color ?? undefined,
        typeLabel: REDIS_DISPLAY_NAME,
        engine: 'redis',
        source: member && { listings: member.listings.value, refresh: () => member.refresh() },
        searchTerm: term,
        ...(connectionStatuses
          ? { connected: connectionStatuses.value[profile.id] === 'online' }
          : {})
      });
      if (root) byProfile.set(profile.id, root);
    }
    return byProfile;
  });

  const shownRows = computed(() => [...roots.value.values()].map((root) => root.row));
  /** The database rows of the shown roots that a click opens. */
  const expandableIds = computed(() =>
    collectRowIds(
      shownRows.value,
      (row) => !!row.expandable && !row.opensFromChevron && isPostgresqlNavigationRowId(row.id)
    )
  );

  const memberOf = (connectionId: string): RedisNavigationApi | undefined => {
    const member = navigation.member(connectionId);
    return member && isRedisNavigation(member) ? member : undefined;
  };

  // A note line's parent is its root's: F5 on a note lists the databases.
  const isProfileRoot = (rowId: string) =>
    rowId.startsWith(PROFILE_PREFIX) &&
    profiles.peek().some((profile) => `${PROFILE_PREFIX}${profile.id}` === rowId.replace(NOTE, ''));

  /** The member whose rows hold `rowId`: its root, a database or an entry row. */
  function ownerOf(rowId: string): RedisNavigationApi | undefined {
    if (rowId.startsWith(PROFILE_PREFIX)) {
      return memberOf(rowId.replace(NOTE, '').slice(PROFILE_PREFIX.length));
    }
    return members
      .peek()
      .find((member) => member.itemOf(rowId) !== undefined || member.entryOf(rowId) !== undefined);
  }

  const profileOf = (connectionId: string) => {
    const profile = profiles.peek().find((row) => row.id === connectionId);
    return profile && { configRevision: profile.configRevision, name: profile.name };
  };

  return {
    async refreshAll(connectionId: string, quiet = false): Promise<boolean> {
      const member = memberOf(connectionId);
      if (!member) return false;
      await member.refreshAll(quiet);
      return true;
    },
    roots,
    profileCount: computed(() => profiles.value.length),
    owns: (rowId) =>
      isProfileRoot(rowId) || (isPostgresqlNavigationRowId(rowId) && ownerOf(rowId) !== undefined),
    isExpandable: (rowId) => expandableIds.peek().has(rowId),
    refresh(rowId: string): boolean {
      const listId = isStatusRowId(rowId) ? statusRowParentId(rowId) : rowId;
      const member = ownerOf(listId);
      // A root that never opened has no member yet: it opens, and its first read lists the
      // server, not the cache.
      if (!member) {
        if (!isProfileRoot(listId)) return false;
        const rootId = listId.replace(NOTE, '');
        markRedisRefreshOnOpen(rootId.slice(PROFILE_PREFIX.length));
        expandItems?.([rootId]);
        return true;
      }
      // Every row of a profile lists the databases again; a closed root opens to show them.
      member.refresh();
      const rootId = `${PROFILE_PREFIX}${member.connectionId}`;
      if (!member.listings.peek().has(rootId)) expandItems?.([rootId]);
      return true;
    },
    targetOf(rowId: string): RedisMenuTarget | StatusTarget | null {
      if (isProfileRoot(rowId)) {
        const connectionId = rowId.slice(PROFILE_PREFIX.length);
        const profile = profileOf(connectionId);
        return profile
          ? {
              type: 'redisRoot',
              connectionId,
              configRevision: profile.configRevision,
              connectionName: profile.name,
              rowId
            }
          : null;
      }
      if (!isStatusRowId(rowId)) {
        const member = ownerOf(rowId);
        const item = member?.itemOf(rowId);
        const profile = member && profileOf(member.connectionId);
        if (!member || !item || !profile) return null;
        return {
          type: 'redisDatabase',
          connectionId: member.connectionId,
          configRevision: profile.configRevision,
          rowId,
          locator: item.locator
        };
      }
      const listId = statusRowParentId(rowId);
      const member = ownerOf(listId);
      const profile = member && profileOf(member.connectionId);
      if (!member || !profile) return null;
      return statusTargetOf(member.listings.peek().get(listId), {
        connectionId: member.connectionId,
        configRevision: profile.configRevision,
        rowId,
        listId
      });
    },
    isLive(target: RedisMenuTarget | StatusTarget): boolean {
      const profile = profileOf(target.connectionId);
      if (!profile || profile.configRevision !== target.configRevision) return false;
      // A pin's check is the pin list's (`sidebar.redisMenuActions.ts`).
      if (target.type === 'redisRoot' || target.type === 'redisPin') return true;
      if (target.type === 'catalogStatus') {
        return ownerOf(target.listId)?.listings.peek().has(target.listId) === true;
      }
      // The listing still holds the database: a refresh that dropped it closes its menu.
      return ownerOf(target.rowId)?.itemOf(target.rowId) !== undefined;
    },
    profileOf,
    connectionOf: (rowId) => ownerOf(rowId)?.connectionId,
    previewRowOf(rowId) {
      // Tracked reads, so an open card follows the listing and the profile.
      const listingOf = (member: RedisNavigationApi | undefined) =>
        member?.listings.value.get(`${PROFILE_PREFIX}${member.connectionId}`)?.listing;
      if (rowId.startsWith(PROFILE_PREFIX)) {
        const connectionId = rowId.slice(PROFILE_PREFIX.length);
        const profile = profiles.value.find((row) => row.id === connectionId);
        if (!profile) return undefined;
        const member = members.value.find((one) => one.connectionId === connectionId);
        return { connectionId, connectionName: profile.name, listing: listingOf(member) };
      }
      for (const member of members.value) {
        const listing = listingOf(member);
        const item = listing?.items.find((one) => one.id === rowId);
        if (!item) continue;
        const profile = profiles.value.find((row) => row.id === member.connectionId);
        if (!profile) return undefined;
        return { connectionId: member.connectionId, connectionName: profile.name, item, listing };
      }
      return undefined;
    },
    openEntry(rowId: string): boolean {
      if (!rowId.startsWith('nav:')) return false;
      const owner = ownerOf(rowId);
      const entry = owner?.entryOf(rowId);
      if (!owner || !entry) return false;
      if (entry.entry === 'browse') {
        void openRedisBrowser(ctx.deps, {
          connectionId: owner.connectionId,
          database: entry.database
        });
      } else {
        void openRedisConsole(ctx.deps, {
          connectionId: owner.connectionId,
          database: entry.database
        });
      }
      return true;
    },
    async revealOf(connectionId, locator) {
      if (!profileOf(connectionId)) return { hidden: 'The connection is gone.' };
      // A listed root that holds no row of the database hides it: the filter shows only the
      // databases with keys, and this one has none now. An unlisted root opens.
      const path = redisRevealPath(connectionId, locator);
      const listing = memberOf(connectionId)
        ?.listings.peek()
        .get(`${PROFILE_PREFIX}${connectionId}`)?.listing;
      if (listing && !listing.items.some((item) => item.id === path.row)) {
        return { hidden: `db${locator.database} has no keys, so the list does not show it.` };
      }
      return path;
    }
  };
}

/**
 * The SQLite part of the connection tree: each SQLite profile's root row
 * with its object rows, and what an expand, a refresh or a status row's action does on those
 * rows. It follows ClickHouse's (`sidebar.clickhouseTree.ts`) with one listing a
 * profile; `sidebar.sqlTrees.ts` puts every engine's tree behind one API.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import type { NavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import { isPostgresqlNavigationRowId } from '@shared/providers/postgresql/postgresqlNavigation';
import { SQLITE_DISPLAY_NAME, SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqliteCatalogItem } from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { sqliteResourceRowId, sqliteRevealPath } from '@shared/providers/sqlite/sqliteNavigation';
import type { PostgresqlMenuTarget, SqliteMenuTarget } from '../../sidebar.targets';
import { isStatusRowId, statusRowParentId } from '../../utils/statusRowIds';
import { collectRowIds, type SqlRootRows, statusTargetOf } from '../sidebar.sqlRows';
import {
  isSqliteNavigation,
  markSqliteRefreshOnOpen,
  type SqliteListingView,
  type SqliteNavigationApi
} from './sidebar.sqliteNavigation';
import { buildSqliteRoot } from './sidebar.sqliteRows';

/** A status row's target: every SQL engine's. */
type StatusTarget = Extract<PostgresqlMenuTarget, { type: 'catalogStatus' }>;

/** What a SQLite row's hover card reads (`sidebar.sqlitePreview.ts`). */
export interface SqlitePreviewRow {
  connectionId: string;
  connectionName: string;
  /** The revision of the profile, which keys the table's description read. */
  configRevision: number;
  /** The listed object; absent for the root row. */
  item?: SqliteCatalogItem;
  /** The open listings of the connection's member, by row ID. */
  listings: ReadonlyMap<string, SqliteListingView>;
}

export interface SqliteTree {
  /** Each SQLite root with its rows, by the profile ID; a root the filter hides is absent. */
  readonly roots: ReadSignal<ReadonlyMap<string, SqlRootRows>>;
  /** How many SQLite profiles the section holds, for its header count. */
  readonly profileCount: ReadSignal<number>;
  /** Whether a row is a SQLite root or catalog row, which the MongoDB handlers must skip. */
  owns(rowId: string): boolean;
  /** Whether a click on the row opens or closes it: no SQLite catalog row opens yet. */
  isExpandable(rowId: string): boolean;
  /** Refreshes the file's listing from the root, an object or a status row. */
  refresh(rowId: string): boolean;
  /** Refresh All of a connection; false when its tree was never opened. */
  refreshAll(connectionId: string, quiet?: boolean): Promise<boolean>;
  /** The menu target of a row, captured when the menu opens; null for none. */
  targetOf(rowId: string): SqliteMenuTarget | StatusTarget | null;
  /** Whether the tree still holds a target's row at the revision it was captured at. */
  isLive(target: SqliteMenuTarget | StatusTarget): boolean;
  profileOf(connectionId: string): { configRevision: number; name: string } | undefined;
  /** The root or the listed table or view of a hovered row, for its card; undefined for another. */
  previewRowOf(rowId: string): SqlitePreviewRow | undefined;
  revealOf(
    connectionId: string,
    locator: SqliteLocator
  ): Promise<{ open: string[]; row: string } | { hidden: string }>;
}

export interface SqliteTreeCollaborators {
  navigation: NavigationHost;
  searchTerm: ReadSignal<string>;
  /** Opens rows: a closed root's Refresh opens it. */
  expandItems?: (ids: string[]) => void;
  /** The statuses route: a profile is `online` while a host process of it runs. */
  connectionStatuses?: ReadSignal<Record<string, 'online' | 'offline'>>;
}

const PROFILE_PREFIX = 'connection:';

export function createSqliteTree(ctx: Ctx, collaborators: SqliteTreeCollaborators): SqliteTree {
  const { navigation, searchTerm, expandItems, connectionStatuses } = collaborators;
  const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
  const profiles = computed(() =>
    (summaries.data.value ?? []).filter(
      (row) => row.providerId === SQLITE_PROVIDER_ID && row.availability !== 'unsupported'
    )
  );
  const members = computed<readonly SqliteNavigationApi[]>(() =>
    navigation.members.value.filter(isSqliteNavigation)
  );

  const roots = computed<ReadonlyMap<string, SqlRootRows>>(() => {
    const byProfile = new Map<string, SqlRootRows>();
    const term = searchTerm.value;
    const built = new Map(members.value.map((member) => [member.connectionId, member]));
    for (const profile of profiles.value) {
      const member = built.get(profile.id);
      const root = buildSqliteRoot({
        connectionId: profile.id,
        name: profile.name,
        color: profile.color ?? undefined,
        typeLabel: SQLITE_DISPLAY_NAME,
        engine: 'sqlite',
        source: member && {
          listings: member.listings.value,
          relationOf: member.relationOf,
          refresh: () => member.refresh()
        },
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
  /** The catalog rows of the shown roots that a click opens. */
  const expandableIds = computed(() =>
    collectRowIds(
      shownRows.value,
      (row) => !!row.expandable && !row.opensFromChevron && isPostgresqlNavigationRowId(row.id)
    )
  );

  const memberOf = (connectionId: string): SqliteNavigationApi | undefined => {
    const member = navigation.member(connectionId);
    return member && isSqliteNavigation(member) ? member : undefined;
  };

  const isProfileRoot = (rowId: string) =>
    rowId.startsWith(PROFILE_PREFIX) &&
    profiles.peek().some((profile) => `${PROFILE_PREFIX}${profile.id}` === rowId);

  /** The member whose rows hold `rowId`: its root or an object. */
  function ownerOf(rowId: string): SqliteNavigationApi | undefined {
    if (rowId.startsWith(PROFILE_PREFIX)) return memberOf(rowId.slice(PROFILE_PREFIX.length));
    return members.peek().find((member) => member.itemOf(rowId) !== undefined);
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
      // A root that never opened has no member yet: it opens, and its first read lists the file,
      // not the cache, as in Redis's tree.
      if (!member) {
        if (!isProfileRoot(listId)) return false;
        markSqliteRefreshOnOpen(listId.slice(PROFILE_PREFIX.length));
        expandItems?.([listId]);
        return true;
      }
      // Every row of a profile lists the one file again; a closed root opens to show it. An open
      // object row reads its columns again too.
      member.refresh();
      member.refreshRelation(listId);
      const rootId = `${PROFILE_PREFIX}${member.connectionId}`;
      if (!member.listings.peek().has(rootId)) expandItems?.([rootId]);
      return true;
    },
    targetOf(rowId: string): SqliteMenuTarget | StatusTarget | null {
      if (isProfileRoot(rowId)) {
        const connectionId = rowId.slice(PROFILE_PREFIX.length);
        const profile = profileOf(connectionId);
        return profile
          ? {
              type: 'sqliteRoot',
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
          type: 'sqliteObject',
          connectionId: member.connectionId,
          configRevision: profile.configRevision,
          rowId,
          locator: item.locator,
          label: item.name,
          ...(item.metadata.kind === 'table' && item.metadata.tableType === 'virtual'
            ? { virtualTable: true as const }
            : {})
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
    isLive(target: SqliteMenuTarget | StatusTarget): boolean {
      const profile = profileOf(target.connectionId);
      if (!profile || profile.configRevision !== target.configRevision) return false;
      // A pin's check is the pin list's (`sidebar.sqliteMenuActions.ts`).
      if (target.type === 'sqliteRoot' || target.type === 'sqlitePin') return true;
      if (target.type === 'catalogStatus') {
        return ownerOf(target.listId)?.listings.peek().has(target.listId) === true;
      }
      // The listing still holds the object: a refresh that dropped it closes its menu.
      return ownerOf(target.rowId)?.itemOf(target.rowId) !== undefined;
    },
    profileOf,
    previewRowOf(rowId) {
      // Tracked reads, so an open card follows the listing and the profile.
      if (rowId.startsWith(PROFILE_PREFIX)) {
        const connectionId = rowId.slice(PROFILE_PREFIX.length);
        const profile = profiles.value.find((row) => row.id === connectionId);
        if (!profile) return undefined;
        return {
          connectionId,
          connectionName: profile.name,
          configRevision: profile.configRevision,
          listings: memberOf(connectionId)?.listings.value ?? new Map()
        };
      }
      if (!isPostgresqlNavigationRowId(rowId)) return undefined;
      for (const member of members.value) {
        const listings = member.listings.value;
        const item = member.itemOf(rowId);
        if (!item) continue;
        const profile = profiles.value.find((row) => row.id === member.connectionId);
        if (!profile) return undefined;
        return {
          connectionId: member.connectionId,
          connectionName: profile.name,
          configRevision: profile.configRevision,
          item,
          listings
        };
      }
      return undefined;
    },
    async revealOf(connectionId, locator) {
      if (!profileOf(connectionId)) return { hidden: 'The connection is gone.' };
      // SQLite has no filter that hides an object: the root opens to it. An index or a trigger
      // is under its table, in its group, as the listing says.
      if (locator.kind === 'index' || locator.kind === 'trigger') {
        const rowId = sqliteResourceRowId(connectionId, locator);
        const metadata = ownerOf(rowId)?.itemOf(rowId)?.metadata;
        if (metadata && 'table' in metadata) {
          const table = sqliteResourceRowId(connectionId, {
            version: 1,
            providerId: 'sqlite',
            kind: 'table',
            name: metadata.table
          });
          const group = `${table}|${locator.kind === 'index' ? 'indexes' : 'triggers'}`;
          return {
            open: [`connection:${connectionId}`, table, group],
            row: `${group}|${locator.name}`
          };
        }
      }
      return sqliteRevealPath(connectionId, locator);
    }
  };
}

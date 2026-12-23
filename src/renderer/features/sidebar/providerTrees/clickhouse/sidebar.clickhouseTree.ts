/**
 * The ClickHouse part of the connection tree: each ClickHouse profile's
 * root row with its catalog rows, and what a click, an expand, a refresh or a menu does on those
 * rows. It follows PostgreSQL's (`sidebar.postgresqlTree.ts`); a database holds its groups, with
 * no schema level. `sidebar.sqlTrees.ts` puts both trees behind one API.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import type { NavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import type { ClickhouseCatalogItem } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import { clickhouseRevealPath } from '@shared/providers/clickhouse/clickhouseNavigation';
import { isPostgresqlNavigationRowId } from '@shared/providers/postgresql/postgresqlNavigation';
import { CLICKHOUSE_DISPLAY_NAME, CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { DEFAULT_CLICKHOUSE_TREE } from '@shared/providers/providerUiState';
import { isChildVisible } from '@shared/tree/treeChildFilters';
import {
  type ChangeVisibility,
  drawsHiddenRow,
  type RowVisibility,
  rowVisibility
} from '../../rows/sidebar.hiddenRows';
import type { ClickhouseMenuTarget, PostgresqlMenuTarget } from '../../sidebar.targets';
import { hiddenRowId } from '../../utils/hiddenRowIds';
import { isStatusRowId, statusRowParentId } from '../../utils/statusRowIds';
import {
  collectRowIds,
  isShownDatabase,
  type SqlRootRows,
  statusTargetOf
} from '../sidebar.sqlRows';
import {
  type ClickhouseListingView,
  type ClickhouseNavigationApi,
  isClickhouseNavigation
} from './sidebar.clickhouseNavigation';
import { buildClickhouseRoot } from './sidebar.clickhouseRows';

/** A status row's target: every SQL engine's. */
type StatusTarget = Extract<PostgresqlMenuTarget, { type: 'catalogStatus' }>;

/** What a hover card of a ClickHouse row reads (`sidebar.clickhousePreview.ts`). */
export interface ClickhousePreviewRow {
  connectionId: string;
  connectionName: string;
  /** The catalog item of a database or object row; absent for the root. */
  item?: ClickhouseCatalogItem;
  /** The open listings of the connection's member, by row ID. */
  listings: ReadonlyMap<string, ClickhouseListingView>;
  /** The groups of a database item, for its counts. */
  groupsOf?: ClickhouseNavigationApi['groupsOf'];
}

export interface ClickhouseTree {
  /** Each ClickHouse root with its rows, by the profile ID; a root the filter hides is absent. */
  readonly roots: ReadSignal<ReadonlyMap<string, SqlRootRows>>;
  /** How many ClickHouse profiles the section holds, for its header count. */
  readonly profileCount: ReadSignal<number>;
  /** Whether a row is a ClickHouse root or catalog row, which the MongoDB handlers must skip. */
  owns(rowId: string): boolean;
  /** Whether a click on the row opens or closes it: a database or a group. */
  isExpandable(rowId: string): boolean;
  /** Refreshes the row's listing, a status row's, a database's groups or an object's group. */
  refresh(rowId: string): boolean;
  /** Refresh All of a connection; false when its tree was never opened. */
  refreshAll(connectionId: string, quiet?: boolean): Promise<boolean>;
  /** The menu target of a row, captured when the menu opens; null for none. */
  targetOf(rowId: string): ClickhouseMenuTarget | StatusTarget | null;
  /** Whether the tree still holds a target's row at the revision it was captured at. */
  isLive(target: ClickhouseMenuTarget | StatusTarget): boolean;
  /** The profile's revision and name, or undefined when it is gone. */
  profileOf(connectionId: string): { configRevision: number; name: string } | undefined;
  loadMore(listId: string): void;
  /** What a hover card of `rowId` reads. Tracked, so a card follows its listings. */
  previewRowOf(rowId: string): ClickhousePreviewRow | undefined;
  /** Where Reveal goes: the rows to open and the row to focus, or why the filter hides it. */
  revealOf(
    connectionId: string,
    locator: ClickhouseLocator
  ): Promise<{ open: string[]; row: string } | { hidden: string }>;
  /** What Hide and Show Again read of a database or object target; undefined for any other. */
  visibilityOf(target: ClickhouseMenuTarget): RowVisibility | undefined;
}

export interface ClickhouseTreeCollaborators {
  navigation: NavigationHost;
  searchTerm: ReadSignal<string>;
  /** Opens rows: a closed database's Refresh opens it. */
  expandItems?: (ids: string[]) => void;
  /** The statuses route: a profile is `online` while its context is open. */
  connectionStatuses?: ReadSignal<Record<string, 'online' | 'offline'>>;
  /** A hidden child's Show Again; no hidden row is drawn without it. */
  changeVisibility?: ChangeVisibility;
}

const PROFILE_PREFIX = 'connection:';

export function createClickhouseTree(
  ctx: Ctx,
  collaborators: ClickhouseTreeCollaborators
): ClickhouseTree {
  const { navigation, searchTerm, expandItems, connectionStatuses, changeVisibility } =
    collaborators;
  const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
  const profiles = computed(() =>
    (summaries.data.value ?? []).filter(
      // A profile that needs its password typed keeps its root; the connect asks for it.
      (row) => row.providerId === CLICKHOUSE_PROVIDER_ID && row.availability !== 'unsupported'
    )
  );
  const members = computed<readonly ClickhouseNavigationApi[]>(() =>
    navigation.members.value.filter(isClickhouseNavigation)
  );

  const roots = computed<ReadonlyMap<string, SqlRootRows>>(() => {
    const byProfile = new Map<string, SqlRootRows>();
    const term = searchTerm.value;
    const built = new Map(members.value.map((member) => [member.connectionId, member]));
    for (const profile of profiles.value) {
      const member = built.get(profile.id);
      const root = buildClickhouseRoot({
        connectionId: profile.id,
        name: profile.name,
        color: profile.color ?? undefined,
        typeLabel: CLICKHOUSE_DISPLAY_NAME,
        engine: 'clickhouse',
        source: member && {
          listings: member.listings.value,
          tree: member.tree.value,
          ownDatabase: member.ownDatabase.value,
          groupsOf: member.groupsOf,
          loadMore: member.loadMore,
          relationOf: member.relationOf,
          // The tree's refresh: a database's button refreshes its groups.
          refresh: (rowId) => void refresh(rowId),
          ...(changeVisibility
            ? {
                showAgain: (path: string[], name: string) =>
                  changeVisibility(visibilityAt(member, path, name), 'show')
              }
            : {})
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
  /** The rows of the shown roots that open: databases and groups. */
  const expandableIds = computed(() =>
    collectRowIds(
      shownRows.value,
      (row) => !!row.expandable && !row.opensFromChevron && isPostgresqlNavigationRowId(row.id)
    )
  );
  /** Every row the shown roots draw. */
  const drawnIds = computed(() => collectRowIds(shownRows.value, () => true));

  const memberOf = (connectionId: string): ClickhouseNavigationApi | undefined => {
    const member = navigation.member(connectionId);
    return member && isClickhouseNavigation(member) ? member : undefined;
  };

  /**
   * A row's visibility under the member's tree options, with the names of its container's listed
   * children: the databases, or a database's objects of every kind.
   */
  function visibilityAt(
    member: ClickhouseNavigationApi,
    path: string[],
    name: string
  ): RowVisibility {
    const listings = member.listings.peek();
    const itemsAt = (rowId: string) => listings.get(rowId)?.listing?.items ?? [];
    const rootId = `${PROFILE_PREFIX}${member.connectionId}`;
    const database =
      path.length > 0
        ? itemsAt(rootId).find((item) => item.kind === 'database' && item.name === path[0])
        : undefined;
    const listed =
      path.length === 0
        ? itemsAt(rootId)
        : database
          ? member.groupsOf(database).flatMap((group) => itemsAt(group.id))
          : [];
    return rowVisibility(
      member.tree.peek(),
      { providerId: 'clickhouse', connectionId: member.connectionId, path, name },
      listed.map((item) => item.name),
      member.ownDatabase.peek()
    );
  }

  const isProfileRoot = (rowId: string) =>
    rowId.startsWith(PROFILE_PREFIX) &&
    profiles.peek().some((profile) => `${PROFILE_PREFIX}${profile.id}` === rowId);

  /** The member whose rows hold `rowId`: its listings, its items or its groups. */
  function ownerOf(rowId: string): ClickhouseNavigationApi | undefined {
    if (rowId.startsWith(PROFILE_PREFIX)) return memberOf(rowId.slice(PROFILE_PREFIX.length));
    return members
      .peek()
      .find(
        (member) =>
          member.listings.peek().has(rowId) || member.itemOf(rowId) || member.groupOf(rowId)
      );
  }

  const profileOf = (connectionId: string) => {
    const profile = profiles.peek().find((row) => row.id === connectionId);
    return profile && { configRevision: profile.configRevision, name: profile.name };
  };

  function refresh(rowId: string): boolean {
    const listId = isStatusRowId(rowId) ? statusRowParentId(rowId) : rowId;
    const member = ownerOf(listId);
    if (!member) return false;
    const listings = member.listings.peek();
    if (listings.has(listId) || listId.startsWith(PROFILE_PREFIX) || member.groupOf(listId)) {
      member.refresh(listId);
      // A closed row opens, and its first listing goes to the server.
      if (!listings.has(listId)) expandItems?.([listId]);
      return true;
    }
    const item = member.itemOf(listId);
    if (!item) return false;
    if (item.kind === 'database') {
      // A database lists nothing itself: its groups list again, and a closed one opens.
      for (const group of member.groupsOf(item)) member.refresh(group.id);
      if (!member.groupsOf(item).some((group) => listings.has(group.id))) {
        expandItems?.([item.id]);
      }
      return true;
    }
    // An object's metadata comes from the listing that holds it; an open one's columns too.
    member.refreshRelation(listId);
    for (const [id, view] of listings) {
      if (view.listing?.items.some((row) => row.id === listId)) {
        member.refresh(id);
        return true;
      }
    }
    return false;
  }

  function targetOf(rowId: string): ClickhouseMenuTarget | StatusTarget | null {
    if (isProfileRoot(rowId)) {
      const connectionId = rowId.slice(PROFILE_PREFIX.length);
      const profile = profileOf(connectionId);
      return profile
        ? {
            type: 'clickhouseRoot',
            connectionId,
            configRevision: profile.configRevision,
            connectionName: profile.name,
            rowId
          }
        : null;
    }
    if (isStatusRowId(rowId)) {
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
    }
    const member = ownerOf(rowId);
    const profile = member && profileOf(member.connectionId);
    if (!member || !profile) return null;
    const base = {
      connectionId: member.connectionId,
      configRevision: profile.configRevision,
      rowId
    };
    const item = member.itemOf(rowId);
    if (!item) return null;
    const { locator } = item;
    if (locator.kind === 'database') return { ...base, type: 'clickhouseDatabase', locator };
    return {
      ...base,
      type: 'clickhouseObject',
      locator,
      label: item.name,
      ...(item.metadata.engine ? { engine: item.metadata.engine } : {})
    };
  }

  function isLive(target: ClickhouseMenuTarget | StatusTarget): boolean {
    const profile = profileOf(target.connectionId);
    if (!profile || profile.configRevision !== target.configRevision) return false;
    // A pin's check is the pin list's (`sidebar.clickhouseMenuActions.ts`).
    if (target.type === 'clickhousePin' || target.type === 'clickhouseRoot') return true;
    if (target.type === 'catalogStatus') {
      return ownerOf(target.listId)?.listings.peek().has(target.listId) === true;
    }
    // A member keeps the rows it learned, so the drawn rows decide.
    return ownerOf(target.rowId) !== undefined && drawnIds.peek().has(target.rowId);
  }

  return {
    visibilityOf(target) {
      const member = memberOf(target.connectionId);
      if (!member) return undefined;
      if (target.type === 'clickhouseDatabase') {
        return visibilityAt(member, [], target.locator.database);
      }
      if (target.type === 'clickhouseObject') {
        return visibilityAt(member, [target.locator.database], target.locator.name);
      }
      return undefined;
    },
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
    refresh,
    targetOf,
    isLive,
    profileOf,
    loadMore: (listId) => ownerOf(listId)?.loadMore(listId),
    previewRowOf(rowId) {
      if (isProfileRoot(rowId)) {
        const connectionId = rowId.slice(PROFILE_PREFIX.length);
        const profile = profiles.value.find((row) => row.id === connectionId);
        if (!profile) return undefined;
        return {
          connectionId,
          connectionName: profile.name,
          listings: memberOf(connectionId)?.listings.value ?? new Map()
        };
      }
      if (!isPostgresqlNavigationRowId(rowId)) return undefined;
      for (const member of members.value) {
        const listings = member.listings.value;
        const item = member.itemOf(rowId);
        if (!item) continue;
        const profile = profiles.value.find((row) => row.id === member.connectionId);
        return {
          connectionId: member.connectionId,
          connectionName: profile?.name ?? '',
          item,
          listings,
          groupsOf: member.groupsOf
        };
      }
      return undefined;
    },
    async revealOf(connectionId, locator) {
      const member = memberOf(connectionId);
      // A connection never opened has no member: its stored options decide.
      const options =
        member?.tree.peek() ??
        (await ctx.deps.trpc.uiState.getProviderState
          .query({ connectionId })
          .then((state) => state.tree)
          .catch(() => DEFAULT_CLICKHOUSE_TREE));
      // The filter never hides the profile's own database.
      const own =
        member?.ownDatabase.peek() ??
        (await ctx.deps.trpc.providerProfiles.get
          .query({ connectionId })
          .then((view) =>
            view.availability === 'available' && view.providerId === 'clickhouse'
              ? view.config.database
              : undefined
          )
          .catch(() => undefined));
      const { database } = locator;
      const databaseHidden = !isShownDatabase(database, options, own);
      // A hidden database shows under the root's hidden row, which draws no system name alone.
      if (databaseHidden && !drawsHiddenRow('clickhouse', [], [database])) {
        return { hidden: `The connection's database filter hides the database ${database}.` };
      }
      const path = clickhouseRevealPath(connectionId, locator);
      // A hidden row opens too, so a row a rule hides shows, dim, under it.
      const hidden = [
        databaseHidden ? path.open[0] : undefined,
        locator.kind !== 'database' && !isChildVisible(options, [database], locator.name)
          ? path.open[1]
          : undefined
      ].flatMap((id) => (id === undefined ? [] : [hiddenRowId(id)]));
      return { open: [...path.open, ...hidden], row: path.row };
    }
  };
}

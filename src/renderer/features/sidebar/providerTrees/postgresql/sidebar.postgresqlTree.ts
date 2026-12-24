/**
 * The PostgreSQL part of the connection tree: each PostgreSQL profile's root
 * row with its catalog rows, and what a click, an expand or a refresh does on those rows.
 *
 * The roots come from the profile summaries, which hold every provider's profiles; the MongoDB
 * records do not. `buildTreeNodes` places a root where the `connections` section's node puts it.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import type { NavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import type { PostgresqlCatalogItem } from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  isPostgresqlNavigationRowId,
  POSTGRESQL_OTHER_GROUPS,
  POSTGRESQL_OTHER_ROW,
  POSTGRESQL_RELATION_GROUPS
} from '@shared/providers/postgresql/postgresqlNavigation';
import { POSTGRESQL_DISPLAY_NAME, POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { ChangeVisibility, RowVisibility } from '../../rows/sidebar.hiddenRows';
import type { PostgresqlMenuTarget } from '../../sidebar.targets';
import { isStatusRowId, statusRowParentId } from '../../utils/statusRowIds';
import { collectRowIds, statusTargetOf } from '../sidebar.sqlRows';
import {
  isPostgresqlNavigation,
  type PostgresqlNavigationApi
} from './sidebar.postgresqlNavigation';
import type { PostgresqlPreviewRow } from './sidebar.postgresqlPreview';
import { revealPostgresqlRow } from './sidebar.postgresqlReveal';
import { buildPostgresqlRoot, type PostgresqlRootRows } from './sidebar.postgresqlRows';
import { visibilityAt, visibilityOfTarget } from './sidebar.postgresqlVisibility';

export interface PostgresqlTree {
  /** Each PostgreSQL root with its rows, by the profile ID; a root the filter hides is absent. */
  readonly roots: ReadSignal<ReadonlyMap<string, PostgresqlRootRows>>;
  /** How many PostgreSQL profiles the section holds, for its header count. */
  readonly profileCount: ReadSignal<number>;
  /** Whether a row is a PostgreSQL root or catalog row, which the MongoDB handlers must skip. */
  owns(rowId: string): boolean;
  /** Whether a click on the row opens or closes it: a database, a schema or a group. */
  isExpandable(rowId: string): boolean;
  /**
   * Refreshes the row's listing, a status row's, an object's group, or a schema's open groups
   * (the Tables group when none is open); false for a row with nothing to refresh. F5, the
   * refresh button and the menu's Refresh call it.
   */
  refresh(rowId: string): boolean;
  /** Refresh All of a connection; false when its tree was never opened. */
  refreshAll(connectionId: string, quiet?: boolean): Promise<boolean>;
  /** The menu target of a row, captured when the menu opens; null for none. */
  targetOf(rowId: string): PostgresqlMenuTarget | null;
  /** Whether the tree still holds a target's row at the revision it was captured at. */
  isLive(target: PostgresqlMenuTarget): boolean;
  /** The profile's revision and name, or undefined when it is gone. */
  profileOf(connectionId: string): { configRevision: number; name: string } | undefined;
  /** The connection's built member, for its setting. */
  memberOf(connectionId: string): PostgresqlNavigationApi | undefined;
  loadMore(listId: string): void;
  /**
   * What a hover card of `rowId` reads: the root of a PostgreSQL profile, or a row
   * one of the members listed, with its connection. Tracked, so a card follows its listings.
   */
  previewRowOf(rowId: string): PostgresqlPreviewRow | undefined;
  /**
   * Where Reveal goes: the rows to open and the row to focus, or why the tree options hide the
   * row. A schema the tree folds into its database focuses the database row.
   */
  revealOf(
    connectionId: string,
    locator: PostgresqlLocator
  ): Promise<{ open: string[]; row: string } | { hidden: string }>;
  /**
   * What Hide and Show Again read of a database, schema or relation target
   * (`sidebar.hiddenRows.ts`); undefined for any other target.
   */
  visibilityOf(target: PostgresqlMenuTarget): RowVisibility | undefined;
}

export interface PostgresqlTreeCollaborators {
  navigation: NavigationHost;
  searchTerm: ReadSignal<string>;
  /** Opens rows: a schema's Refresh opens its Tables group when none is open. */
  expandItems?: (ids: string[]) => void;
  /** The statuses route: a PostgreSQL profile is `online` while its context is open. */
  connectionStatuses?: ReadSignal<Record<string, 'online' | 'offline'>>;
  /** A hidden child's Show Again; no hidden row is drawn without it. */
  changeVisibility?: ChangeVisibility;
}

const PROFILE_PREFIX = 'connection:';

export function createPostgresqlTree(
  ctx: Ctx,
  collaborators: PostgresqlTreeCollaborators
): PostgresqlTree {
  const { navigation, searchTerm, expandItems, connectionStatuses, changeVisibility } =
    collaborators;
  const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
  const profiles = computed(() =>
    (summaries.data.value ?? []).filter(
      // A profile that needs its password typed keeps its root; the connect asks for it.
      (row) => row.providerId === POSTGRESQL_PROVIDER_ID && row.availability !== 'unsupported'
    )
  );

  const members = computed<readonly PostgresqlNavigationApi[]>(() =>
    navigation.members.value.filter(isPostgresqlNavigation)
  );

  const roots = computed<ReadonlyMap<string, PostgresqlRootRows>>(() => {
    const byProfile = new Map<string, PostgresqlRootRows>();
    const term = searchTerm.value;
    const built = new Map(members.value.map((member) => [member.connectionId, member]));
    for (const profile of profiles.value) {
      const member = built.get(profile.id);
      const root = buildPostgresqlRoot({
        connectionId: profile.id,
        name: profile.name,
        color: profile.color ?? undefined,
        typeLabel: POSTGRESQL_DISPLAY_NAME,
        engine: 'postgresql',
        source: member && {
          listings: member.listings.value,
          tree: member.tree.value,
          ownDatabase: member.ownDatabase.value,
          groupsOf: member.groupsOf,
          otherRowOf: member.otherRowOf,
          foldedSchemaOf: member.foldedSchemaOf,
          loadMore: member.loadMore,
          relationOf: member.relationOf,
          // The tree's refresh: a folded database's button refreshes its tables too.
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

  /** The member whose open listings hold `rowId`. */
  function listingMemberOf(rowId: string): PostgresqlNavigationApi | undefined {
    if (rowId.startsWith(PROFILE_PREFIX)) {
      const member = navigation.member(rowId.slice(PROFILE_PREFIX.length));
      return member && isPostgresqlNavigation(member) ? member : undefined;
    }
    for (const member of members.peek()) {
      if (member.listings.peek().has(rowId)) return member;
    }
    return undefined;
  }

  const isProfileRoot = (rowId: string) =>
    rowId.startsWith(PROFILE_PREFIX) &&
    profiles.peek().some((profile) => `${PROFILE_PREFIX}${profile.id}` === rowId);

  const shownRows = computed(() => [...roots.value.values()].map((root) => root.row));
  /** The rows of the shown roots that open: databases, schemas and groups. */
  const expandableIds = computed(() =>
    collectRowIds(
      shownRows.value,
      (row) => !!row.expandable && !row.opensFromChevron && isPostgresqlNavigationRowId(row.id)
    )
  );
  /** Every row the shown roots draw. */
  const drawnIds = computed(() => collectRowIds(shownRows.value, () => true));

  /** The member whose rows hold `rowId`, by its items and groups as well as its listings. */
  function ownerOf(rowId: string): PostgresqlNavigationApi | undefined {
    const listed = listingMemberOf(rowId);
    if (listed) return listed;
    return members.peek().find((member) => member.itemOf(rowId) || member.groupOf(rowId));
  }

  const profileOf = (connectionId: string) => {
    const profile = profiles.peek().find((row) => row.id === connectionId);
    return profile && { configRevision: profile.configRevision, name: profile.name };
  };

  const memberOf = (connectionId: string) => {
    const member = navigation.member(connectionId);
    return member && isPostgresqlNavigation(member) ? member : undefined;
  };

  /**
   * Lists a row's children from the server. A closed root, database or group opens, and its first
   * listing goes to the server whatever the cache holds.
   */
  function refreshList(member: PostgresqlNavigationApi, listId: string, open: string[]): void {
    member.refresh(listId);
    if (!member.listings.peek().has(listId)) expandItems?.([...open, listId]);
  }

  /** A schema lists nothing itself: its open groups list again, or its relations open. */
  function refreshSchema(
    member: PostgresqlNavigationApi,
    schema: PostgresqlCatalogItem,
    listings: ReadonlyMap<string, unknown>
  ): void {
    const groups = member.groupsOf(schema);
    const open = groups.filter((group) => listings.has(group.id));
    for (const group of open) member.refresh(group.id);
    if (open.length > 0) return;
    // A closed schema opens, and each of its relation kinds lists from the server.
    for (const group of groups) {
      if (POSTGRESQL_RELATION_GROUPS.some((kind) => kind.id === group.groupId)) {
        member.refresh(group.id);
      }
    }
    expandItems?.([schema.id]);
  }

  function refresh(rowId: string): boolean {
    const listId = isStatusRowId(rowId) ? statusRowParentId(rowId) : rowId;
    const member = ownerOf(listId);
    if (!member) return false;
    const listings = member.listings.peek();
    // A folded schema's listings are the database row's children.
    const folded = member.foldedSchemaOf(listId);
    // The `Other objects` row lists nothing itself: its kinds list again.
    const group = member.groupOf(listId);
    if (group?.group.groupId === POSTGRESQL_OTHER_ROW.id) {
      const kinds = member
        .groupsOf(group.schema)
        .filter((kind) => POSTGRESQL_OTHER_GROUPS.some((other) => other.id === kind.groupId));
      for (const kind of kinds) member.refresh(kind.id);
      return true;
    }
    // A closed kind is no row of its own: its schema opens and lists, so no dead `nav:` ID goes
    // into the saved expansion (a collapsed schema's refresh button).
    if (group && !listings.has(listId)) {
      refreshSchema(member, group.schema, listings);
      return true;
    }
    if (listings.has(listId) || listId.startsWith(PROFILE_PREFIX)) {
      refreshList(member, listId, []);
      if (folded) refreshSchema(member, folded, listings);
      return true;
    }
    const item = member.itemOf(listId);
    if (!item) return false;
    if (item.kind === 'database') {
      refreshList(member, listId, []);
      if (folded) refreshSchema(member, folded, listings);
      return true;
    }
    if (item.kind === 'schema') {
      refreshSchema(member, item, listings);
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

  function targetOf(rowId: string): PostgresqlMenuTarget | null {
    if (isProfileRoot(rowId)) {
      const connectionId = rowId.slice(PROFILE_PREFIX.length);
      const profile = profileOf(connectionId);
      return profile
        ? {
            type: 'postgresqlRoot',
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
    const group = member.groupOf(rowId);
    if (group && group.schema.locator.kind === 'schema') {
      return {
        ...base,
        type: 'postgresqlGroup',
        schema: group.schema.locator,
        groupId: group.group.groupId,
        label: group.group.label
      };
    }
    const item = member.itemOf(rowId);
    if (!item) return null;
    const { locator } = item;
    if (locator.kind === 'database') return { ...base, type: 'postgresqlDatabase', locator };
    if (locator.kind === 'schema') return { ...base, type: 'postgresqlSchema', locator };
    const { metadata } = item;
    return {
      ...base,
      type: 'postgresqlObject',
      locator,
      label: item.name,
      ...(metadata.kind === 'function' || metadata.kind === 'procedure'
        ? { signature: metadata.signature }
        : {})
    };
  }

  function isLive(target: PostgresqlMenuTarget): boolean {
    const profile = profileOf(target.connectionId);
    if (!profile || profile.configRevision !== target.configRevision) return false;
    // A pin's check is the pin list's (`sidebar.postgresqlMenuActions.ts`).
    if (target.type === 'postgresqlPin') return true;
    if (target.type === 'postgresqlRoot') return true;
    if (target.type === 'catalogStatus') {
      return ownerOf(target.listId)?.listings.peek().has(target.listId) === true;
    }
    // A member keeps the rows it learned, so the drawn rows decide.
    return ownerOf(target.rowId) !== undefined && drawnIds.peek().has(target.rowId);
  }

  return {
    roots,
    visibilityOf(target) {
      const member = memberOf(target.connectionId);
      return member && visibilityOfTarget(member, target);
    },
    profileCount: computed(() => profiles.value.length),
    owns: (rowId) => isProfileRoot(rowId) || isPostgresqlNavigationRowId(rowId),
    isExpandable: (rowId) => expandableIds.peek().has(rowId),
    refresh,
    targetOf,
    isLive,
    profileOf,
    memberOf,
    async refreshAll(connectionId: string, quiet = false): Promise<boolean> {
      const member = navigation.member(connectionId);
      if (!member || !isPostgresqlNavigation(member)) return false;
      await member.refreshAll(quiet);
      return true;
    },
    loadMore: (listId) => ownerOf(listId)?.loadMore(listId),
    previewRowOf(rowId) {
      if (isProfileRoot(rowId)) {
        const connectionId = rowId.slice(PROFILE_PREFIX.length);
        const profile = profiles.value.find((row) => row.id === connectionId);
        if (!profile) return undefined;
        const found = navigation.member(connectionId);
        const member = found && isPostgresqlNavigation(found) ? found : undefined;
        return {
          connectionId,
          connectionName: profile.name,
          listings: member?.listings.value ?? new Map()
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
    revealOf: (connectionId, locator) =>
      revealPostgresqlRow(ctx, memberOf(connectionId), connectionId, locator)
  };
}

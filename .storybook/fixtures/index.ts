/**
 * The world: one `MockWorld` covering every read the app makes before its first paint, plus those
 * of the common screens. `world(...)` composes a base with a shallow override, so a story states
 * only its difference and every other read still answers. The workspace is a parameter because four
 * procedures must agree on it (`workspace.ts`).
 *
 * A read that answers nothing is not neutral: an empty `connectionTree.getDbSchemas` pins
 * "IntelliSense loading…", a missing `uiState.getFeatureVisibility` hides toolbar parts, and a
 * missing `themes.getActive` leaves the fallback palette. An unlisted procedure answers `null`, so
 * when a story shows an empty screen, check that its read is here.
 */

import { DEFAULT_POSTGRESQL_TREE } from '../../src/shared/providers/providerUiState';
import type { MockAnswer, MockWorld } from '../mocks/trpc';
import {
  MCP_ACTIVITY,
  MCP_PERMISSION_TIERS,
  MCP_SETTINGS_OFF,
  NO_APPROVALS,
  NO_OPERATIONS,
  OPERATION_LOG_FACETS,
  OPERATION_LOG_PAGE,
  OPERATION_LOGS,
  operationLogDetail,
  RESPONSE_STORAGE_CONFIG
} from './activity';
import {
  type CatalogParentInput,
  cachedResourcesFrom,
  descriptionFrom,
  descriptionsFrom,
  listingFrom
} from './catalogFromTree';
import {
  CONNECTION_STATUSES,
  CONNECTIONS,
  connectionsServedBy,
  MONGODB_ONLY,
  PRODUCTION,
  profileRoutesOf,
  STAGING
} from './connections';
import { EMPTY_MAP, SHOP_MAP } from './databaseMap';
import { CUSTOMERS, ORDERS, PRODUCTS } from './documents';
import {
  CURRENT_OPS,
  DATABASE_NAMES,
  PROFILER_ENTRIES,
  PROFILER_STATUS,
  SERVER_STATUS
} from './monitoring';
import { curationFor, schemasFor } from './schemas';

/**
 * `Production` is a replica set; nothing else is.
 *
 * Typed rather than inline because `MockAnswer` also accepts a subscription driver, and a
 * function returning `null` matches that arm too.
 */
const REPLICA_SET_STATUS = ((input: { connectionId: string }) =>
  input.connectionId === PRODUCTION.id
    ? {
        setName: 'atlas-shop-prod-shard-0',
        members: [
          {
            name: 'shop-prod-shard-00-00.f8k2n.mongodb.net:27017',
            stateStr: 'PRIMARY',
            health: 1
          },
          {
            name: 'shop-prod-shard-00-01.f8k2n.mongodb.net:27017',
            stateStr: 'SECONDARY',
            health: 1
          }
        ]
      }
    : null) as MockAnswer<'connectionTree.getReplicaSetStatus'>;
/** One role's full record, privileges included — the single-role read. */
const ROLE_BY_REF = ((input: { role: string; db: string }) =>
  ROLES.find((r) => r.role === input.role && r.db === input.db) ??
  null) as MockAnswer<'users.getRole'>;

/** Who holds one role. A role absent from the table is held by nothing, which is a real state. */
const ROLE_MEMBERS_BY_REF = ((input: { role: string; db: string }) =>
  ROLE_MEMBERS_BY_KEY[`${input.db}.${input.role}`] ??
  NO_ROLE_MEMBERS) as MockAnswer<'users.getRoleMembers'>;

import type { ClickhouseCatalogRequest } from '../../src/shared/providers/clickhouse/clickhouseCatalog';
import type { PostgresqlCatalogRequest } from '../../src/shared/providers/postgresql/postgresqlCatalog';
import { clickhouseListingFrom } from './clickhouseCatalog';
import { postgresqlListingFrom } from './postgresqlCatalog';
import { redisListingFrom } from './redisCatalog';
import { FAVORITES, PINNED_COLLECTIONS, SNIPPETS, treeForSection } from './sidebar';
import { sqliteListingFrom } from './sqliteCatalog';
import {
  activeTheme,
  FEATURE_VISIBILITY,
  KEYBINDING_OVERRIDES,
  THEME_ROWS,
  UI_STATE
} from './system';
import {
  ATLAS_CONFIG_UNSET,
  CAPABILITY_FULL,
  NO_ROLE_MEMBERS,
  ROLE_MEMBERS_BY_KEY,
  ROLES,
  ROLES_LIST,
  USER_DETAIL,
  USERS
} from './users';
import type { WorkspaceFixture } from './workspace';

export type { MockWorld } from '../mocks/trpc';
export { mockError, NEVER_RESOLVE } from '../mocks/trpc';
export * from './activity';
export * from './clickhouseCatalog';
export * from './connections';
export * from './databaseMap';
export * from './documents';
export * from './monitoring';
export * from './postgresqlCatalog';
export * from './redisCatalog';
export * from './schemas';
export * from './sidebar';
export * from './sqliteCatalog';
export * from './system';
export * from './users';
export * from './workspace';

export type WorldOptions = {
  /** Which built-in theme the app is on. The toolbar picker overrides it per story. */
  themeId?: string;
};

export function world(
  fixture: WorkspaceFixture,
  overrides: MockWorld = {},
  options: WorldOptions = {}
): MockWorld {
  const themeId = options.themeId ?? 'monghoul-dark';

  const base: MockWorld = {
    'workspace.getShell': fixture.shell,
    'workspace.get': fixture.workspace,
    'tab.get': (input: { id: string }) => fixture.byId[input.id],
    'tab.search': [],
    'tab.listClosedTabs': [],

    // The safe summaries and views every profile read goes through.
    ...profileRoutesOf(CONNECTIONS),
    'providerProfiles.providers': MONGODB_ONLY,
    'connectionTree.getConnectionStatuses': CONNECTION_STATUSES,
    'providerCatalog.listPins': PINNED_COLLECTIONS,
    'connectionTree.getDbSchemas': (input: { dbName: string }) => schemasFor(input.dbName),
    'connectionTree.getSchemaCuration': (input: { dbName: string; collectionName: string }) =>
      curationFor(input.dbName, input.collectionName),
    /*
      A REPLICA SET, so the query toolbar draws its read-preference dropdown.
      
      Nothing mocked this before, which means that dropdown had never been rendered in a story —
      and it is the part that made the toolbar wrap, because it is a third elastic control that
      only some connections have. `Production` is the replica set; every other connection answers
      `null` and draws two dropdowns as before.
    */
    'connectionTree.getReplicaSetStatus': REPLICA_SET_STATUS,
    /*
      One collection's index list, for the Explain view's offers: Staging only, where `status_1` is
      hidden. Production's Explain scenes scan `orders` by `status` beside the tree's
      `status_1`, so they keep answering nothing and keep their offers to look at.
    */
    'connectionTree.getIndexes': (input: {
      connectionId: string;
      dbName: string;
      collectionName: string;
    }) =>
      input.connectionId === STAGING.id
        ? (STAGING.databases
            ?.find((db) => db.name === input.dbName)
            ?.collections?.find((coll) => coll.name === input.collectionName)?.indexes ?? [])
        : [],

    'favoriteQueries.getAll': FAVORITES,
    'sidebarTree.getBySection': (input: { section: 'favorites' | 'pinned' | 'connections' }) =>
      treeForSection(input.section),
    'snippets.getAll': SNIPPETS,

    'uiState.get': UI_STATE,
    // A PostgreSQL connection's `Show system schemas` and saved expansion.
    'uiState.getProviderState': { tree: DEFAULT_POSTGRESQL_TREE, navigation: null },
    'uiState.getFeatureVisibility': FEATURE_VISIBILITY,
    'uiState.getKeybindingOverrides': KEYBINDING_OVERRIDES,
    'uiState.getDismissedTips': [],
    /*
     * OFF, unlike the app's default — the one place this world deliberately differs from a fresh
     * install. The tip overlay is `fixed`, bottom-centre, and shows on a timer, so leaving it on
     * would drop a floating card into an unpredictable subset of the screenshots. A story about
     * tips should turn them back on rather than every other story fighting them.
     */
    'uiState.getTipsEnabled': false,
    'uiState.getTelemetryEnabled': false,
    'uiState.getAutoUpdateEnabled': true,
    'uiState.getDefaultResultView': null,
    'uiState.getAutoSchemaAnalysis': true,
    'uiState.getSchemaSampleSize': 500,
    'uiState.getDateDisplayFormat': 'local',

    /*
     * The healthy state, because that is what a machine with a working keychain reports and the
     * screenshots should show the ordinary case. A story about the degraded banner overrides it.
     */
    'system.getSecretsStatus': {
      state: 'keychain',
      source: 'keychain',
      unreadableSecrets: 0,
      pendingSecrets: 0,
      migratedAt: '2026-09-08T00:00:00.000Z'
    },

    'themes.getAll': THEME_ROWS,
    'themes.getActive': activeTheme(themeId),
    'themes.getActiveThemeId': themeId,

    'operations.listOperations': NO_OPERATIONS,
    'operationLogs.listActivities': OPERATION_LOG_PAGE,
    'operationLogs.countActivities': OPERATION_LOGS.length,
    'operationLogs.activityFacets': OPERATION_LOG_FACETS,
    'operationLogs.getActivity': (input: { logId: string }) => operationLogDetail(input),
    // The counts and the steps: none by default, so every older scene stays as it was.
    'operationLogs.activityCounts': {
      total: OPERATION_LOGS.length,
      states: {},
      categories: {},
      origins: {}
    },
    'operationLogs.listActivitySteps': [],
    'operationLogs.storageSize': 184_320,
    'operationLogs.getResponseStorageConfig': RESPONSE_STORAGE_CONFIG,

    'mcp.getSettings': MCP_SETTINGS_OFF,
    'mcp.listPermissionTiers': MCP_PERMISSION_TIERS,
    'mcp.listPendingApprovals': NO_APPROVALS,
    'mcp.getActivity': MCP_ACTIVITY,
    'mcp.activityCount': MCP_ACTIVITY.length,
    // v2 names: the repository offers a 1.x row's tool as its v2 name.
    'mcp.activityDistinctTools': [
      'create_index',
      'drop_collection',
      'profile_list',
      'query_execute'
    ],
    'mcp.getActivityById': MCP_ACTIVITY[0],
    'mcp.activityDistinctClients': ['Claude Code', 'Cursor'],
    'mcp.activityStorageSize': 40_960,

    'monitoring.getServerStatus': SERVER_STATUS,
    'monitoring.getCurrentOps': CURRENT_OPS,
    'monitoring.listDatabaseNames': DATABASE_NAMES,
    'monitoring.getProfilerStatus': PROFILER_STATUS,
    'monitoring.getProfilerData': PROFILER_ENTRIES,

    'databaseMap.get': (input: { connectionId: string; dbName: string }) =>
      input.dbName === 'archive' ? EMPTY_MAP : SHOP_MAP,
    // No hints by default: every scene but the ones about the map shows a database never
    // scanned, which is what the editor and the results looked like before the map existed.
    'databaseMap.getHints': { relationships: [] },
    // No scan offer by default: the offer's own scene turns it on.
    'databaseMap.offer': { offer: false },
    'databaseMap.offersOff': { off: false },
    // By a top-level field of the customers or the products, as the sidecar's one `findOne` reads.
    'databaseMap.followReference': (input: {
      collection: string;
      path: string;
      value: unknown;
    }) => {
      const documents =
        input.collection === 'customers'
          ? CUSTOMERS
          : input.collection === 'products'
            ? PRODUCTS
            : [];
      const want = JSON.stringify(input.value);
      const document = documents.find((d) => JSON.stringify(d[input.path]) === want);
      return { document: document ?? null, ms: 2 };
    },

    'users.getCapability': CAPABILITY_FULL,
    'users.listUsers': USERS,
    /*
     * The LIST read carries no privileges and the SINGLE read does, which is the server's own
     * contract rather than a shortcut — `usersService.listRoles` sends `{ rolesInfo: 1 }` with no
     * `showPrivileges`, and MongoDB then omits the key entirely (checked against a running
     * server). Answering both with the same objects graded every custom role from privileges a
     * self-hosted server never sends, and left the state it always sends in no story at all.
     */
    'users.listRoles': ROLES_LIST,
    'users.getUser': USER_DETAIL,
    /*
     * Per role, not `ROLES[0]` for all of them. One static answer printed `analyticsReader`'s two
     * grants under a header saying `shopOperator`, and — because that object carries no
     * `inheritedPrivileges` — the pane read "Effective privileges · 0 actions. This role grants
     * nothing." for a role that inherits `readWrite`. A false statement about a security object,
     * visible in every screenshot of that scene.
     */
    'users.getRole': ROLE_BY_REF,
    'users.getRoleMembers': ROLE_MEMBERS_BY_REF,
    'atlas.getConfigState': ATLAS_CONFIG_UNSET,

    // The Generate Data modal previews before it writes, and an unanswered preview renders as
    // "Preview failed: Cannot read properties of null" — an error message about the mock rather
    // than about the feature.
    // Shaped like the fields asked for: the request names no collection, so a field list with
    // `email` and no `orderNumber` is the customers form, so the preview matches it.
    'generate.generatePreviewV2': (input: { documentConfig?: { fields?: { name: string }[] } }) => {
      const names = (input.documentConfig?.fields ?? []).map((field) => field.name);
      const customers = names.includes('email') && !names.includes('orderNumber');
      return {
        success: true as const,
        documents: (customers ? CUSTOMERS : ORDERS).slice(0, 2),
        count: 2
      };
    },

    'system.getLogs': { content: '', totalSize: 0, readFrom: 0 }
  };

  const merged: MockWorld = { ...base, ...overrides };
  // The renderer reads the catalog through the providerCatalog routes.
  // They answer from the connections this world's profile routes serve (`profileRoutesOf`), so a
  // scene that overrides the connections shows the same rows in every read.
  const tree = () => connectionsServedBy(merged['providerProfiles.get']);
  const derived: Record<string, (input: never) => unknown> = {
    // A SQL request names its provider; it reads that engine's fixture.
    'providerCatalog.listChildren': (
      input: CatalogParentInput | PostgresqlCatalogRequest | ClickhouseCatalogRequest
    ) =>
      'providerId' in input && input.providerId === 'postgresql'
        ? postgresqlListingFrom(input)
        : 'providerId' in input && input.providerId === 'clickhouse'
          ? clickhouseListingFrom(input)
          : listingFrom(tree(), input as CatalogParentInput),
    // SQLite's one listing of the file.
    'providerCatalog.sqliteListChildren': () => sqliteListingFrom(),
    // Redis's databases.
    'providerCatalog.redisListDatabases': () => redisListingFrom(),
    'providerCatalog.describeChildren': (input: CatalogParentInput) =>
      descriptionsFrom(tree(), input),
    'providerCatalog.describe': (input: Parameters<typeof descriptionFrom>[1]) =>
      descriptionFrom(tree(), input),
    'providerCatalog.listCachedResources': (input: Parameters<typeof cachedResourcesFrom>[1]) =>
      cachedResourcesFrom(tree(), input)
  };
  for (const [route, answer] of Object.entries(derived)) {
    if (!(route in overrides)) (merged as Record<string, unknown>)[route] = answer;
  }
  return merged;
}

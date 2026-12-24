/**
 * Every registry modal opened over the running app, with props typed against `ModalPropsMap`, so
 * a props change breaks `typecheck:storybook` in the same commit.
 */

import { visibleRelationships } from '@renderer/features/databaseMap/mapModel';
import type { MutationReviewView } from '@renderer/platform/services/mutationReview';
import type { OperationInfo } from '@shared/operations';
import type { ClickhouseObjectDescription } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { PostgresqlResourceDescription } from '@shared/providers/postgresql/postgresqlDescription';
import { DEFAULT_POSTGRESQL_TREE } from '@shared/providers/providerUiState';
import type { SqliteObjectDescription } from '@shared/providers/sqlite/sqliteCatalog';
import type { ConnectionData } from '@shared/types';
import type { Meta, StoryObj } from '@storybook/react';
import {
  ALL_ENGINES,
  ANALYTICS_ID,
  ANALYTICS_POSTGRESQL,
  ANALYTICS_SUMMARY,
  CONNECTIONS,
  COUNTRIES_DESCRIPTION,
  EVENTS_CH_ID,
  EVENTS_CH_SUMMARY,
  EVENTS_CLICKHOUSE,
  HITS_DAILY_MV_DESCRIPTION,
  HITS_DESCRIPTION,
  LOCALHOST,
  MCP_SETTINGS_OFF,
  MCP_SETTINGS_ON,
  MCP_SETTINGS_REVIEW,
  MCP_TOOL_CATEGORIES,
  MONGODB_AND_POSTGRESQL,
  mockError,
  NEVER_RESOLVE,
  OPERATION_LOG_FACETS_WITH_SQL,
  OPERATION_LOG_PAGE_WITH_SQL,
  ORDERS_DDL,
  ORDERS_DESCRIPTION,
  operationLogDetailWithSql,
  PRODUCTION,
  profileRoutesOf,
  profileViewOf,
  REDIS_SERVER_INFO,
  REDIS_SERVER_INFO_REFUSED,
  SESSIONS_REDIS,
  SESSIONS_REDIS_SUMMARY,
  SHOP_COLLECTIONS,
  SHOP_EMAIL_INDEX_DESCRIPTION,
  SHOP_MAP,
  SHOP_ORDERS_DESCRIPTION,
  SHOP_SQLITE,
  SHOP_SQLITE_ID,
  SHOP_SQLITE_SUMMARY,
  SINGLE_ORDER,
  STAGING,
  TOP_PAGES_DESCRIPTION
} from '../../../.storybook/fixtures';
import {
  CONNECTION_LOGS_WORLD,
  FAILED_OPEN_ID,
  LARGE_HISTORY_WORLD,
  NO_FAILED_CONNECTIONS_WORLD,
  UNSAVED_TEST_ID
} from '../../../.storybook/fixtures/connectionLogs';
import {
  ADDRESS_DESCRIPTION,
  BIG_ORDERS_DESCRIPTION,
  EMAIL_DESCRIPTION,
  INVOICE_NUMBER_DESCRIPTION,
  ORDER_STATUS_DESCRIPTION,
  ORDER_TOTAL_DESCRIPTION
} from '../../../.storybook/fixtures/postgresqlDescriptions';
import {
  HITS_GENERATE,
  INVOICES_GENERATE,
  ORDERS_GENERATE,
  previewOf,
  SHIPMENTS_GENERATE
} from '../../../.storybook/fixtures/sqlGenerate';
import { ACTIVE_TAB_ID, USER_MANAGEMENT } from '../../../.storybook/fixtures/workspaces';
import { CLICKHOUSE_REVIEW } from '../../../.storybook/fixtures/workspacesClickhouseEdits';
import type { Emit, MockWorld } from '../../../.storybook/mocks/trpc';
import {
  click,
  confirm,
  fill,
  modal,
  mutationReview,
  scrollTo,
  wait
} from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Modals', ...fullscreen };
export default meta;

const PROD = { connectionId: PRODUCTION.id, connectionName: PRODUCTION.name };
const STAGE = { connectionId: STAGING.id, connectionName: STAGING.name };

export const AddConnection: StoryObj = scene({ steps: [modal('add-connection', { mode: 'add' })] });

/** The Database type list open: each engine with its logo. */
export const AddConnectionDatabaseTypes: StoryObj = scene({
  world: { 'providerProfiles.providers': ALL_ENGINES },
  steps: [
    modal('add-connection', { mode: 'add' }),
    click('[data-testid="connection-database-type"] [role="combobox"]'),
    wait(200)
  ]
});

/** A new connection's tree options: no listing yet, system databases off. */
export const AddConnectionFiltering: StoryObj = scene({
  steps: [modal('add-connection', { mode: 'add' }), click('summary')]
});

/** A MONGODB-OIDC connection to the company's own server, which needs the trust option. */
const CORP_OIDC: ConnectionData = {
  id: 'conn-corp-oidc',
  name: 'Corp (OIDC)',
  uri: 'mongodb://ana%40corp.example@mongo.corp.example:27017?authMechanism=MONGODB-OIDC',
  connectionMode: 'form',
  host: 'mongo.corp.example',
  port: 27017,
  authMethod: 'oidc',
  username: 'ana@corp.example'
};
const EDIT_CORP_OIDC = modal('edit-connection', {
  mode: 'edit',
  profile: profileViewOf(CORP_OIDC)
});

/** The OIDC method and its fields: the sentence, the username hint and the three settings. */
export const ConnectionOidc: StoryObj = scene({ steps: [EDIT_CORP_OIDC] });

/** A Test that waits for the browser sign-in. */
function oidcTestWaitingWorld(): MockWorld {
  let emit: Emit | null = null;
  return {
    'system.onTaskEvent': (push: Emit) => {
      emit = push;
      return () => {
        emit = null;
      };
    },
    'providerProfiles.test': (input: { operationId: string }) => {
      setTimeout(
        () =>
          emit?.({
            type: 'oidcSignIn:started',
            payload: {
              signInId: 'sign-in-scene',
              connectionId: CORP_OIDC.id,
              operationId: input.operationId,
              authorizationUrl: 'https://login.corp.example/oauth2/authorize?client_id=monghoul',
              providerHost: 'login.corp.example'
            }
          }),
        50
      );
      return NEVER_RESOLVE as never;
    }
  };
}

/** Test Connection waiting for the OIDC sign-in. */
export const ConnectionOidcWaiting: StoryObj = scene({
  world: oidcTestWaitingWorld(),
  steps: [EDIT_CORP_OIDC, click('[data-testid="connection-test-btn"]'), wait(300)]
});

/** A development build registers PostgreSQL too, so Add shows the Database type. */
const BOTH_ENGINES = { 'providerProfiles.providers': MONGODB_AND_POSTGRESQL };

/** The Analytics PostgreSQL profile as the details modal reads it. */
const ANALYTICS_LISTED = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    ANALYTICS_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === ANALYTICS_ID
      ? ANALYTICS_POSTGRESQL
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input)
};

/** Every engine a development build registers. */
const ALL_ENGINES_WORLD = { 'providerProfiles.providers': ALL_ENGINES };

/** The Events ClickHouse profile in the profile list, as the details window reads it. */
const EVENTS_LISTED = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    EVENTS_CH_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === EVENTS_CH_ID
      ? EVENTS_CLICKHOUSE
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input)
};

/** Add, then the Database type set to ClickHouse, as a user picks it. */
const chooseClickhouse = [
  modal('add-connection', { mode: 'add' }),
  click('[data-testid="connection-database-type"] [role="combobox"]'),
  click('[data-testid="connection-database-type-option-clickhouse"]'),
  wait(200)
];

/** The ClickHouse form on Add. */
export const AddClickhouseConnection: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseClickhouse,
    fill('[data-testid="connection-name-input"]', 'Events'),
    fill('[data-testid="connection-host-input"]', 'events.ch.internal'),
    fill('[data-testid="connection-database-input"]', 'events'),
    fill('[data-testid="connection-username-input"]', 'analyst')
  ]
});

/** The ClickHouse Security tab: system CAs on 8443, or a CA file. */
export const AddClickhouseConnectionSecurity: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseClickhouse,
    fill('[data-testid="connection-host-input"]', 'events.ch.internal'),
    click('[data-testid="connection-tab-security"]'),
    click('[data-testid="connection-tls-mode"] [role="combobox"]'),
    click('[data-testid="connection-tls-mode-option-verify-ca"]'),
    wait(200)
  ]
});

/** The ClickHouse Advanced tab: its limits, and the database filter with the system ones hidden. */
export const AddClickhouseConnectionAdvanced: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseClickhouse,
    click('[data-testid="connection-tab-advanced"]'),
    click('[data-testid="connection-display-options"] summary'),
    wait(200)
  ]
});

/** ClickHouse's Stage edits: a change is a mutation with no transaction. */
export const AddClickhouseConnectionStageEdits: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseClickhouse,
    click('[data-testid="connection-tab-advanced"]'),
    scrollTo('[data-testid="connection-stage-edits"]')
  ]
});

/** The ClickHouse tree options. */
export const AddClickhouseConnectionTree: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseClickhouse,
    click('[data-testid="connection-tab-advanced"]'),
    click('[data-testid="connection-display-options"] summary'),
    scrollTo('[data-testid="connection-tree-system-databases"]')
  ]
});

/** Paste URL after Apply: the fields hold the URL's values, and the summary has no password. */
export const AddClickhouseConnectionPastedUrl: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseClickhouse,
    click('[data-testid="connection-paste-url"]'),
    fill(
      '[data-testid="connection-paste-url-input"]',
      'https://analyst:secret@events.ch.internal:9443/events'
    ),
    click('[data-testid="connection-paste-url-apply"]'),
    wait(200)
  ]
});

/** Add, then the Database type set to SQLite, as a user picks it. */
const chooseSqlite = [
  modal('add-connection', { mode: 'add' }),
  click('[data-testid="connection-database-type"] [role="combobox"]'),
  click('[data-testid="connection-database-type-option-sqlite"]'),
  wait(200)
];

/** The SQLite form on Add: a file, with no host, user or password. */
export const AddSqliteConnection: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [...chooseSqlite, click('[data-testid="sqlite-open-file"]'), wait(200)]
});

/** New file: the save dialog's place, and the note that the save makes the database. */
export const AddSqliteConnectionNewFile: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseSqlite,
    fill('[data-testid="connection-name-input"]', 'Inventory'),
    click('[data-testid="sqlite-new-file"]'),
    wait(200)
  ]
});

/** The SQLite form's Advanced tab: access, limits, results, auto-run and write protection. */
export const AddSqliteConnectionAdvanced: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [...chooseSqlite, click('[data-testid="connection-tab-advanced"]'), wait(200)]
});

/** Add, then the Database type set to Redis, as a user picks it. */
const chooseRedis = [
  modal('add-connection', { mode: 'add' }),
  click('[data-testid="connection-database-type"] [role="combobox"]'),
  click('[data-testid="connection-database-type-option-redis"]'),
  wait(200)
];

/** What Test Connection answers for a Redis 7.4 primary as the ACL user `app`. */
const REDIS_TEST_ANSWER = {
  providerId: 'redis' as const,
  serverKind: 'redis' as 'redis' | 'valkey',
  serverVersion: '7.4.12',
  role: 'primary' as const,
  user: { name: 'app', verified: true },
  database: 0,
  connectionTimeMs: 12,
  notices: [] as string[],
  guard: null as null | { kind: 'server' | 'app-only' | 'unchecked'; text: string }
};

/** The Redis form on Add. */
export const AddRedisConnection: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseRedis,
    fill('[data-testid="connection-name-input"]', 'Sessions'),
    fill('[data-testid="connection-host-input"]', 'cache.internal')
  ]
});

/** Paste URL with `rediss://`: TLS on, the path as database, an unknown option noted. */
export const AddRedisConnectionPasteUrl: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseRedis,
    click('[data-testid="connection-paste-url"]'),
    fill(
      '[data-testid="connection-paste-url-input"]',
      'rediss://analyst:secret@cache.internal:6380/2?timeout=5'
    ),
    click('[data-testid="connection-paste-url-apply"]'),
    wait(200)
  ]
});

/** A passed Test: the footer line and the body block with the user and the role. */
export const AddRedisConnectionTestPassed: StoryObj = scene({
  world: { ...ALL_ENGINES_WORLD, 'providerProfiles.test': REDIS_TEST_ANSWER },
  steps: [
    ...chooseRedis,
    fill('[data-testid="connection-host-input"]', 'cache.internal'),
    fill('[data-testid="connection-username-input"]', 'app'),
    click('[data-testid="connection-test-btn"]'),
    wait(300)
  ]
});

/** A read-only profile's Test: the guard line says who refuses writes. */
export const AddRedisConnectionTestReadOnly: StoryObj = scene({
  world: {
    ...ALL_ENGINES_WORLD,
    'providerProfiles.test': {
      ...REDIS_TEST_ANSWER,
      serverKind: 'valkey',
      serverVersion: '8.1.11',
      guard: {
        kind: 'app-only',
        text: 'Only Monghoul refuses writes. For a hard limit, use an ACL user without @write.'
      }
    }
  },
  steps: [
    ...chooseRedis,
    click('[data-testid="connection-tab-advanced"]'),
    click('[data-testid="connection-access-mode"] [role="combobox"]'),
    click('[data-testid="connection-access-mode-option-read-only"]'),
    click('[data-testid="connection-test-btn"]'),
    wait(300)
  ]
});

/** A failed Test: the server's words, with no password in them. */
export const AddRedisConnectionTestFailed: StoryObj = scene({
  world: {
    ...ALL_ENGINES_WORLD,
    'providerProfiles.test': mockError(
      'The server refused the user name or the password: WRONGPASS invalid username-password pair or user is disabled.'
    )
  },
  steps: [
    ...chooseRedis,
    fill('[data-testid="connection-username-input"]', 'app'),
    fill('[data-testid="connection-password-input"]', 'not-the-password'),
    click('[data-testid="connection-test-btn"]'),
    wait(300)
  ]
});

/** The Redis Security tab with a CA file and a client certificate. */
export const AddRedisConnectionTls: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseRedis,
    fill('[data-testid="connection-host-input"]', 'cache.internal'),
    click('[data-testid="connection-tab-security"]'),
    click('[data-testid="connection-tls-mode"] [role="combobox"]'),
    click('[data-testid="connection-tls-mode-option-verify-ca"]'),
    fill('input[placeholder="/path/to/ca.crt"]', '/etc/redis/ca.crt'),
    fill('input[placeholder="/path/to/client.crt"]', '/etc/redis/client.crt'),
    fill('input[placeholder="/path/to/client.key"]', '/etc/redis/client.key'),
    click('[data-testid="connection-skip-host-check"]'),
    wait(200)
  ]
});

/** TLS off for a remote host: the note that nothing is encrypted, and SSH on. */
export const AddRedisConnectionSsh: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseRedis,
    fill('[data-testid="connection-host-input"]', 'cache.internal'),
    click('[data-testid="connection-tab-security"]'),
    click('[data-testid="connection-ssh-enabled"]'),
    wait(200)
  ]
});

/** The Advanced tab: access, the time limits, the key browser's settings and write protection. */
export const AddRedisConnectionAdvanced: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [...chooseRedis, click('[data-testid="connection-tab-advanced"]'), wait(200)]
});

/** The Redis Advanced tab with Stage edits off. */
export const AddRedisConnectionStageEdits: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    ...chooseRedis,
    click('[data-testid="connection-tab-advanced"]'),
    click('[data-testid="connection-stage-edits"]'),
    scrollTo('[data-testid="connection-stage-edits"]')
  ]
});

/** Edit of a saved Redis profile: the Database type is fixed text, the password is stored. */
export const EditRedisConnection: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [modal('edit-connection', { mode: 'edit', profile: SESSIONS_REDIS })]
});

/** The saved profile's Security tab: TLS with the system CAs, and SSH with its recorded host key. */
export const EditRedisConnectionSecurity: StoryObj = scene({
  world: ALL_ENGINES_WORLD,
  steps: [
    modal('edit-connection', { mode: 'edit', profile: SESSIONS_REDIS }),
    click('[data-testid="connection-tab-security"]'),
    wait(200)
  ]
});

/** A ClickHouse object's details window: one scene a kind. */
const clickhouseDetailsOf = (described: ClickhouseObjectDescription): StoryObj =>
  scene({
    world: { ...EVENTS_LISTED, 'providerCatalog.describe': described },
    steps: [
      modal('clickhouse-resource-details', {
        connectionId: EVENTS_CH_ID,
        connectionName: 'Events',
        locator: described.locator
      })
    ]
  });

export const ClickhouseDetails: StoryObj = clickhouseDetailsOf(HITS_DESCRIPTION);
export const ClickhouseDetailsView: StoryObj = clickhouseDetailsOf(TOP_PAGES_DESCRIPTION);
export const ClickhouseDetailsMaterializedView: StoryObj =
  clickhouseDetailsOf(HITS_DAILY_MV_DESCRIPTION);
export const ClickhouseDetailsDictionary: StoryObj = clickhouseDetailsOf(COUNTRIES_DESCRIPTION);

/** A SQLite object's details window: a table and an index. */
const sqliteDetailsOf = (described: SqliteObjectDescription): StoryObj =>
  scene({
    world: {
      'providerProfiles.list': [SHOP_SQLITE_SUMMARY],
      'providerCatalog.sqliteDescribe': described
    },
    steps: [
      modal('sqlite-resource-details', {
        connectionId: SHOP_SQLITE_ID,
        connectionName: 'Inventory',
        locator: described.locator
      })
    ]
  });

/** Edit of a saved SQLite profile. */
export const EditSqliteConnection: StoryObj = scene({
  world: { 'providerProfiles.list': [SHOP_SQLITE_SUMMARY] },
  steps: [modal('edit-connection', { mode: 'edit', profile: SHOP_SQLITE })]
});

/** A Redis server's information window. */
const redisServerInfoOf = (info: typeof REDIS_SERVER_INFO): StoryObj =>
  scene({
    world: {
      'providerProfiles.list': [SESSIONS_REDIS_SUMMARY],
      'providerCatalog.redisServerInfo': info
    },
    steps: [
      modal('redis-server-info', {
        connectionId: SESSIONS_REDIS.id,
        connectionName: SESSIONS_REDIS.name
      })
    ]
  });

export const RedisServerInfo: StoryObj = redisServerInfoOf(REDIS_SERVER_INFO);
/** The fixture's writer, read-only and scoped users may not run INFO at all. */
export const RedisServerInfoRefused: StoryObj = redisServerInfoOf(REDIS_SERVER_INFO_REFUSED);

export const SqliteDetails: StoryObj = sqliteDetailsOf(SHOP_ORDERS_DESCRIPTION);
export const SqliteDetailsIndex: StoryObj = sqliteDetailsOf(SHOP_EMAIL_INDEX_DESCRIPTION);

/** A details read the login may not make: the name stays, with the reason and Retry. */
export const ClickhouseDetailsRefused: StoryObj = scene({
  world: {
    ...EVENTS_LISTED,
    'providerCatalog.describe': mockError(
      'Not enough privileges to read events.hits',
      'CATALOG_ACCESS_DENIED'
    )
  },
  steps: [
    modal('clickhouse-resource-details', {
      connectionId: EVENTS_CH_ID,
      connectionName: 'Events',
      locator: HITS_DESCRIPTION.locator
    })
  ]
});

/** Add, then the Database type set to PostgreSQL, as a user picks it. */
const choosePostgresql = [
  modal('add-connection', { mode: 'add' }),
  click('[data-testid="connection-database-type"] [role="combobox"]'),
  click('[data-testid="connection-database-type-option-postgresql"]'),
  wait(200)
];

/** The PostgreSQL form on Add. */
export const AddPostgresqlConnection: StoryObj = scene({
  world: BOTH_ENGINES,
  steps: [
    ...choosePostgresql,
    fill('[data-testid="connection-name-input"]', 'Analytics'),
    fill('[data-testid="connection-host-input"]', 'analytics.db.internal'),
    fill('[data-testid="connection-database-input"]', 'warehouse'),
    fill('[data-testid="connection-username-input"]', 'analyst')
  ]
});

/** The PostgreSQL tree options on Add. */
export const AddPostgresqlConnectionTree: StoryObj = scene({
  world: BOTH_ENGINES,
  steps: [
    ...choosePostgresql,
    fill('[data-testid="connection-name-input"]', 'Analytics'),
    click('[data-testid="connection-display-options"] summary'),
    scrollTo('[data-testid="connection-tree-system-schemas"]')
  ]
});

/** Paste URL applied; the summary shows no credential. */
export const AddPostgresqlConnectionPastedUrl: StoryObj = scene({
  world: BOTH_ENGINES,
  steps: [
    ...choosePostgresql,
    click('[data-testid="connection-paste-url"]'),
    fill(
      '[data-testid="connection-paste-url-input"]',
      'postgresql://analyst:secret@analytics.db.internal:6432/warehouse?sslmode=verify-full&application_name=reports'
    ),
    click('[data-testid="connection-paste-url-apply"]'),
    wait(200)
  ]
});

/** The PostgreSQL Security tab: verify-full with a CA file, SSH on. */
export const AddPostgresqlConnectionSecurity: StoryObj = scene({
  world: BOTH_ENGINES,
  steps: [
    ...choosePostgresql,
    fill('[data-testid="connection-host-input"]', 'analytics.db.internal'),
    click('[data-testid="connection-tab-security"]'),
    click('[data-testid="connection-ssh-enabled"]'),
    wait(200)
  ]
});

/** Edit of a saved PostgreSQL profile: the password box says one is saved. */
export const EditPostgresqlConnection: StoryObj = scene({
  world: BOTH_ENGINES,
  steps: [modal('edit-connection', { mode: 'edit', profile: ANALYTICS_POSTGRESQL })]
});

/** A PostgreSQL table's details. */
export const PostgresqlDetails: StoryObj = scene({
  world: {
    ...ANALYTICS_LISTED,
    'providerCatalog.describe': ORDERS_DESCRIPTION,
    'providerCatalog.ddl': ORDERS_DDL
  },
  steps: [
    modal('postgresql-resource-details', {
      connectionId: ANALYTICS_ID,
      connectionName: 'Analytics',
      locator: ORDERS_DESCRIPTION.locator
    })
  ]
});

/** Every other kind's details: one scene a kind, from the same modal. */
const detailsOf = (described: PostgresqlResourceDescription): StoryObj =>
  scene({
    world: {
      ...ANALYTICS_LISTED,
      'providerCatalog.describe': described
    },
    steps: [
      modal('postgresql-resource-details', {
        connectionId: ANALYTICS_ID,
        connectionName: 'Analytics',
        locator: described.locator
      })
    ]
  });

export const PostgresqlDetailsView: StoryObj = detailsOf(BIG_ORDERS_DESCRIPTION);
export const PostgresqlDetailsFunction: StoryObj = detailsOf(ORDER_TOTAL_DESCRIPTION);
export const PostgresqlDetailsSequence: StoryObj = detailsOf(INVOICE_NUMBER_DESCRIPTION);
export const PostgresqlDetailsEnum: StoryObj = detailsOf(ORDER_STATUS_DESCRIPTION);
export const PostgresqlDetailsComposite: StoryObj = detailsOf(ADDRESS_DESCRIPTION);
export const PostgresqlDetailsDomain: StoryObj = detailsOf(EMAIL_DESCRIPTION);

/** A details read the role may not make, with the server's reason and Retry. */
export const PostgresqlDetailsRefused: StoryObj = scene({
  world: {
    ...ANALYTICS_LISTED,
    'providerCatalog.describe': mockError(
      'permission denied for table orders',
      'CATALOG_ACCESS_DENIED'
    )
  },
  steps: [
    modal('postgresql-resource-details', {
      connectionId: ANALYTICS_ID,
      connectionName: 'Analytics',
      locator: ORDERS_DESCRIPTION.locator
    })
  ]
});

/** The value inspector of a cut text value. */
export const PostgresqlValueInspector: StoryObj = scene({
  steps: [
    modal('postgresql-value-inspector', {
      column: {
        id: 'c3',
        ordinal: 3,
        name: 'notes',
        typeOid: 25,
        typeName: 'text',
        format: 'postgres-text',
        category: 'text'
      },
      cell: {
        kind: 'truncated',
        prefix:
          'Delivered to the side door. The customer asked us to call ahead next time, and '.repeat(
            4
          ),
        originalBytes: 2_481_337
      },
      rowNumber: 42
    })
  ]
});

/** The PostgreSQL Advanced tab: the timeouts, the result cap, the access mode and the guards. */
export const EditPostgresqlConnectionAdvanced: StoryObj = scene({
  world: BOTH_ENGINES,
  steps: [
    modal('edit-connection', { mode: 'edit', profile: ANALYTICS_POSTGRESQL }),
    click('[data-testid="connection-tab-advanced"]'),
    // MongoDB's Write Protection section, switched on, with its note.
    click('[data-testid="connection-write-protection"]'),
    wait(200)
  ]
});

/** The PostgreSQL Advanced tab with Stage edits turned off, under Write Protection. */
export const EditPostgresqlConnectionStageEdits: StoryObj = scene({
  world: BOTH_ENGINES,
  steps: [
    modal('edit-connection', { mode: 'edit', profile: ANALYTICS_POSTGRESQL }),
    click('[data-testid="connection-tab-advanced"]'),
    click('[data-testid="connection-stage-edits"]'),
    scrollTo('[data-testid="connection-stage-edits"]')
  ]
});

/** The MongoDB Advanced tab with Stage edits on. */
export const EditConnectionStageEdits: StoryObj = scene({
  steps: [
    modal('edit-connection', { mode: 'edit', profile: profileViewOf(PRODUCTION) }),
    click('[data-testid="connection-tab-advanced"]'),
    click('[data-testid="connection-stage-edits"]'),
    scrollTo('[data-testid="connection-stage-edits"]')
  ]
});

/** An Atlas replica set with TLS, SCRAM auth and scoped write protection already configured. */
export const EditConnection: StoryObj = scene({
  steps: [modal('edit-connection', { mode: 'edit', profile: profileViewOf(PRODUCTION) })]
});

/** Individual Fields with a saved password: the editor never holds it. */
export const EditConnectionSavedPassword: StoryObj = scene({
  steps: [
    modal('edit-connection', {
      mode: 'edit',
      profile: profileViewOf({
        ...LOCALHOST,
        authMethod: 'scram-sha-256',
        username: 'app',
        uri: 'mongodb://app@localhost:27017/?authSource=admin'
      })
    })
  ]
});

/** The other end of the range: a local server with no auth, configured by host and port. */
export const EditLocalConnection: StoryObj = scene({
  steps: [modal('edit-connection', { mode: 'edit', profile: profileViewOf(LOCALHOST) })]
});

/** The dialog's Security and Advanced tabs. */
export const EditConnectionSecurity: StoryObj = scene({
  steps: [
    modal('edit-connection', { mode: 'edit', profile: profileViewOf(PRODUCTION) }),
    click('[data-testid="connection-tab-security"]'),
    wait(200)
  ]
});

export const EditConnectionAdvanced: StoryObj = scene({
  steps: [
    modal('edit-connection', { mode: 'edit', profile: profileViewOf(PRODUCTION) }),
    click('[data-testid="connection-tab-advanced"]'),
    wait(200)
  ]
});

/** A long Atlas SRV host, the case a narrow window measures first. */
export const EditConnectionLongSrvHost: StoryObj = scene({
  steps: [
    modal('edit-connection', {
      mode: 'edit',
      profile: profileViewOf({
        ...PRODUCTION,
        uri: 'mongodb+srv://app_user@analytics-production-eu-west-1.ab12c.mongodb.net/?retryWrites=true&w=majority'
      })
    }),
    click('[data-testid="connection-mode-form"]'),
    wait(200)
  ]
});

/** The form filled in: a database and its first collection, as the caption on the site says. */
export const CreateDatabase: StoryObj = scene({
  steps: [
    modal('create-database', PROD),
    fill('[data-testid="create-database-name"]', 'billing'),
    fill('[data-testid="create-database-collection"]', 'invoices')
  ]
});

export const CreateCollection: StoryObj = scene({
  steps: [modal('create-collection', { ...PROD, dbName: 'shop' })]
});

export const RenameCollection: StoryObj = scene({
  steps: [modal('rename-collection', { ...PROD, dbName: 'shop', currentCollectionName: 'orders' })]
});

/** The same window for a PostgreSQL schema: any quoted name, and why a name is refused. */
export const RenamePostgresqlSchema: StoryObj = scene({
  world: BOTH_ENGINES,
  steps: [
    modal('rename-collection', {
      connectionId: ANALYTICS_ID,
      connectionName: ANALYTICS_POSTGRESQL.name,
      dbName: 'analytics',
      currentCollectionName: 'sales',
      sql: {
        locator: {
          version: 1,
          providerId: 'postgresql',
          kind: 'schema',
          database: 'analytics',
          schema: 'sales'
        }
      }
    }),
    fill('[data-testid="rename-input"]', 'pg_sales')
  ]
});

/** Rename of a ClickHouse table. */
export const RenameClickhouseTable: StoryObj = scene({
  world: EVENTS_LISTED,
  steps: [
    modal('rename-collection', {
      connectionId: EVENTS_CH_ID,
      connectionName: 'Events',
      dbName: 'events',
      currentCollectionName: 'hits',
      sql: { locator: HITS_DESCRIPTION.locator }
    }),
    fill('[data-testid="rename-input"]', 'hits_2026')
  ]
});

/** Database Map's Add relationship, opened from a field the scan did not link. */
export const AddRelationship: StoryObj = scene({
  steps: [
    modal('add-relationship', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collections: SHOP_COLLECTIONS.map((c) => ({
        name: c.name,
        fields: c.fields.map((f) => f.path)
      })),
      source: { collection: 'reviews', path: 'productId' }
    })
  ]
});

/** Add relationship with the target list open and searched. */
export const AddRelationshipSearch: StoryObj = scene({
  steps: [
    modal('add-relationship', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collections: SHOP_COLLECTIONS.map((c) => ({
        name: c.name,
        fields: c.fields.map((f) => f.path)
      })),
      source: { collection: 'reviews', path: 'productId' }
    }),
    click('[data-testid="add-relationship-target-collection"] [role="combobox"]'),
    fill('input[placeholder="Search..."]', 'pro')
  ]
});

/** Database Map's Export image, opened with `reviews` selected, as the tab opens it. */
export const ExportMapImage: StoryObj = scene({
  steps: [
    modal('export-map-image', {
      connectionName: PRODUCTION.name,
      dbName: 'shop',
      map: SHOP_MAP,
      shown: visibleRelationships(SHOP_MAP.relationships, 'default'),
      screen: { fieldsMode: 'all', expanded: [], selectedCollection: 'reviews' }
    }),
    click('input[aria-label="Neighbours"]')
  ]
});

/** Database Map's Delete Map, from "Last scan", on a map with decisions to keep. */
export const DeleteMap: StoryObj = scene({
  steps: [
    modal('delete-map', {
      connectionId: PRODUCTION.id,
      connectionName: PRODUCTION.name,
      dbName: 'shop',
      decisions: 3,
      hiddenFindings: 1
    })
  ]
});

/** One `tab.search` row of an open tab of Production. */
const searchRow = (id: string, type: string, title: string) => ({
  id,
  type,
  title,
  data: { connectionId: PRODUCTION.id },
  code: null,
  closedAt: null,
  lastActiveAt: null,
  createdAt: new Date(0)
});

/** The connection delete confirmation on Production. */
export const DeleteConnection: StoryObj = scene({
  world: {
    'tab.search': [
      searchRow('tab-orders', 'query', 'Slow orders'),
      searchRow('tab-users', 'query', 'Active users'),
      searchRow('tab-monitor', 'cluster-monitor', 'Production monitor')
    ]
  },
  steps: [
    modal('delete-connection', { connectionId: PRODUCTION.id, connectionName: PRODUCTION.name })
  ]
});

export const RenameDatabase: StoryObj = scene({
  steps: [modal('rename-database', { ...PROD, currentDbName: 'analytics' })]
});

/**
 * The rename while it runs: progress, `Cancel Rename`, and a disabled close
 * (`.wiki/guides/modal-conventions-tasks.md`). The bar sits at its seed until the first progress push.
 */
export const RenameDatabaseRunning: StoryObj = scene({
  steps: [
    // STAGING, since Production is write-protected and would show the confirm first.
    modal('rename-database', { ...STAGE, currentDbName: 'jobs' }),
    fill('[data-testid="rename-input"]', 'jobs_2026'),
    click('[data-testid="rename-submit"]'),
    wait(200)
  ]
});

/** Pre-filled from an existing compound key, which is how "duplicate this index" opens it. */
export const CreateIndex: StoryObj = scene({
  steps: [
    modal('create-index', {
      ...PROD,
      dbName: 'shop',
      collectionName: 'orders',
      initialKeys: { customerId: 1, placedAt: -1 }
    })
  ]
});

/** An unparseable partial filter: Create Index is inert. */
export const CreateIndexInvalidFilter: StoryObj = scene({
  steps: [
    modal('create-index', {
      ...PROD,
      dbName: 'shop',
      collectionName: 'orders',
      initialKeys: { customerId: 1 }
    }),
    fill('[data-testid="create-index-partial-filter"]', '{ "status": "active"')
  ]
});

/** `products`, the one fixture collection with a `$jsonSchema` validator. */
export const ValidationRules: StoryObj = scene({
  world: {
    'connectionTree.getCollectionValidation': {
      validator: {
        $jsonSchema: {
          bsonType: 'object',
          required: ['sku', 'name', 'price', 'category'],
          properties: {
            sku: { bsonType: 'string', pattern: '^[A-Z0-9-]{6,}$' },
            name: { bsonType: 'string', minLength: 2 },
            price: { bsonType: 'decimal', minimum: 0 },
            category: {
              enum: ['Keyboards', 'Mice', 'Monitors', 'Audio', 'Accessories']
            },
            stock: { bsonType: 'int', minimum: 0 }
          }
        }
      },
      validationLevel: 'moderate',
      validationAction: 'error'
    }
  },
  steps: [modal('validation-rules', { ...PROD, dbName: 'shop', collectionName: 'products' })]
});

/** The rules while they load: the read never answers. */
export const ValidationRulesLoading: StoryObj = scene({
  world: { 'connectionTree.getCollectionValidation': NEVER_RESOLVE },
  steps: [modal('validation-rules', { ...PROD, dbName: 'shop', collectionName: 'products' })]
});

/** The rules when the read fails: the dialog says why and offers nothing to save. */
export const ValidationRulesError: StoryObj = scene({
  world: {
    'connectionTree.getCollectionValidation': mockError(
      'not authorized on shop to execute command { listCollections: 1 }'
    )
  },
  steps: [modal('validation-rules', { ...PROD, dbName: 'shop', collectionName: 'products' })]
});

/** Create User and Edit Role over the user management tab; both are `md` forms. */
export const CreateUser: StoryObj = scene({
  workspace: USER_MANAGEMENT,
  steps: [modal('user-editor', { ...PROD, mode: 'create' })]
});

export const CreateRole: StoryObj = scene({
  workspace: USER_MANAGEMENT,
  steps: [modal('role-editor', { ...PROD, mode: 'create' })]
});

/** The action picker filtered: its widest content decides whether `md` is enough. */
export const EditRoleActionFilter: StoryObj = scene({
  workspace: USER_MANAGEMENT,
  steps: [
    modal('role-editor', { ...PROD, mode: 'edit', role: { role: 'analyticsReader', db: 'admin' } }),
    fill('input[placeholder="Filter actions…"]', 'transition')
  ]
});

/** The dense state: `analyticsReader` comes back with two privilege rows already built. */
export const EditRole: StoryObj = scene({
  workspace: USER_MANAGEMENT,
  steps: [
    modal('role-editor', { ...PROD, mode: 'edit', role: { role: 'analyticsReader', db: 'admin' } })
  ]
});

/** The Atlas credentials dialog, one story per credential type: the two share no text. */
export const AtlasCredentials: StoryObj = scene({
  steps: [modal('atlas-api-keys', { ...PROD })]
});

export const AtlasCredentialsServiceAccount: StoryObj = scene({
  steps: [
    modal('atlas-api-keys', { ...PROD }),
    click('[data-testid="atlas-auth-type"] [role="combobox"]'),
    click('[data-testid="atlas-auth-type-option-service-account"]'),
    wait(200)
  ]
});

/** The analysed schema of `orders`, including its sparse fields and detected enums. */
export const AnalyzeSchema: StoryObj = scene({
  steps: [
    modal('analyze-schema', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'orders'
    })
  ]
});

/** The Detection rules tab of `orders`. */
export const AnalyzeSchemaRules: StoryObj = scene({
  steps: [
    modal('analyze-schema', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'orders'
    }),
    click('[data-testid="schema-tab-rules"]')
  ]
});

/** Schema Analysis of a PostgreSQL table; no Detection rules tab. */
export const AnalyzeSchemaSql: StoryObj = scene({
  world: {
    'providerProfiles.list': [
      ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
      ANALYTICS_SUMMARY
    ],
    'sqlSchema.analyze': {
      version: 2,
      sampleSize: 500,
      documentCount: 1_204_331,
      analyzedAt: '2026-10-24T18:00:00.000Z',
      sampling: { method: 'tablesample', percent: 0.083 },
      fields: [
        {
          name: 'id',
          types: ['int8'],
          count: 500,
          present: 500,
          eligible: 500,
          nulls: 0,
          distinct: 500,
          min: '1204',
          max: '9223372036854770001'
        },
        {
          name: 'status',
          types: ['text'],
          count: 500,
          present: 500,
          eligible: 500,
          nulls: 0,
          distinct: 3,
          values: [
            { value: 'shipped', type: 'text', count: 310 },
            { value: 'open', type: 'text', count: 140 },
            { value: 'cancelled', type: 'text', count: 50 }
          ]
        },
        {
          name: 'total',
          types: ['numeric'],
          count: 488,
          present: 488,
          eligible: 500,
          nulls: 12,
          distinct: 471,
          min: '0.50',
          max: '18450.00'
        },
        {
          name: 'placed_at',
          types: ['timestamptz'],
          count: 500,
          present: 500,
          eligible: 500,
          nulls: 0,
          distinct: 500,
          min: '2024-01-03 08:12:44+00',
          max: '2026-10-24 17:58:02+00'
        }
      ]
    }
  },
  steps: [
    modal('analyze-schema', {
      connectionId: ANALYTICS_ID,
      dbName: 'shop',
      collectionName: 'sales.orders',
      sql: {
        locator: {
          version: 1,
          providerId: 'postgresql',
          kind: 'table',
          database: 'shop',
          schema: 'sales',
          name: 'orders'
        }
      }
    }),
    click('[data-testid="schema-analyze-btn"]'),
    wait(400)
  ]
});

/** Test data for customers, with the email and country generators open. */
export const GenerateData: StoryObj = scene({
  steps: [
    modal('generate-data', {
      connectionId: STAGING.id,
      dbName: 'shop',
      collectionName: 'customers'
    }),
    click('[data-testid="generate-field-expand-email"]'),
    click('[data-testid="generate-field-expand-country"]'),
    wait(200)
  ]
});

/** The field pane open: a primitive and an array of objects. */
export const GenerateDataExpanded: StoryObj = scene({
  steps: [
    modal('generate-data', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'orders'
    }),
    click('[data-testid="generate-field-expand-customerId"]'),
    click('[data-testid="generate-field-expand-items"]'),
    wait(200)
  ]
});

/** Generate Data while it runs, before the first progress push. */
export const GenerateDataRunning: StoryObj = scene({
  world: { 'generate.generateDataV2': NEVER_RESOLVE },
  steps: [
    modal('generate-data', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'orders'
    }),
    wait(300),
    click('[data-testid="generate-start-btn"]'),
    wait(200)
  ]
});

export const ExportCollection: StoryObj = scene({
  steps: [
    modal('export-collection', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'orders'
    })
  ]
});

/** Export Collection with its advanced options open through the real `<summary>`. */
export const ExportCollectionAdvanced: StoryObj = scene({
  steps: [
    modal('export-collection', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'orders'
    }),
    // A file, a limit and a filter, so the site's shot shows the form as it is sent: the caption
    // there names all three, and the empty form shows only placeholders.
    click('[data-testid="file-location-browse"]'),
    wait(200),
    fill('[role="dialog"] input[type="number"]', '10000'),
    fill('[role="dialog"] input[placeholder^="{"]', '{"status": "shipped"}'),
    click('summary')
  ]
});

/** Export Collection while it runs. */
export const ExportCollectionRunning: StoryObj = scene({
  world: { 'export.exportToJSON': NEVER_RESOLVE },
  steps: [
    modal('export-collection', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'orders'
    }),
    click('[data-testid="file-location-browse"]'),
    wait(200),
    click('[data-testid="export-start"]'),
    wait(200)
  ]
});

/** The Another Collection destination: the target connection, database and collection. */
export const ExportCollectionToCollection: StoryObj = scene({
  steps: [
    modal('export-collection', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'orders'
    }),
    click('[data-testid="export-destination"] [role="combobox"]'),
    click('[data-testid="export-destination-option-collection"]'),
    wait(200)
  ]
});

export const ExportDatabase: StoryObj = scene({
  steps: [modal('export-database', { connectionId: PRODUCTION.id, dbName: 'shop' })]
});

/** Export Database WHILE IT RUNS, after a folder pick and Start Export. */
export const ExportDatabaseRunning: StoryObj = scene({
  world: { 'connectionTree.exportDatabase': NEVER_RESOLVE },
  steps: [
    modal('export-database', { connectionId: PRODUCTION.id, dbName: 'shop' }),
    wait(200),
    click('[data-testid="file-location-browse"]'),
    wait(200),
    click('[data-testid="export-start"]'),
    wait(200)
  ]
});

/** The profile list with the PostgreSQL profile, so a SQL window names its connection. */
const SQL_PROFILES = {
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    ANALYTICS_SUMMARY
  ]
};

/** Export Table on a PostgreSQL table: a row limit and a WHERE filter. */
export const ExportSqlTable: StoryObj = scene({
  world: SQL_PROFILES,
  steps: [
    modal('export-collection', {
      connectionId: ANALYTICS_ID,
      dbName: 'shop',
      collectionName: 'sales.orders',
      sql: {
        locator: {
          version: 1,
          providerId: 'postgresql',
          kind: 'table',
          database: 'shop',
          schema: 'sales',
          name: 'orders'
        }
      }
    }),
    click('summary')
  ]
});

/** Export Keys of a Redis database. */
export const ExportRedisKeys: StoryObj = scene({
  world: { 'providerProfiles.list': [SESSIONS_REDIS_SUMMARY] },
  steps: [
    modal('export-collection', {
      connectionId: SESSIONS_REDIS.id,
      dbName: '0',
      collectionName: 'db0',
      redis: { database: 0, pattern: 'session:*', type: 'hash', source: 'tab' }
    })
  ]
});

/** A keys file as `redisImport.preview` reads it. */
const KEYS_PREVIEW = {
  fileName: 'sessions-db0.jsonl',
  bytes: 48_213,
  server: 'redis' as const,
  database: 0,
  keys: 120,
  ended: 'complete' as const,
  sample: [
    { key: 'session:42', type: 'hash', ttlMs: '1792000' },
    { key: 'session:43', type: 'hash', ttlMs: '86000' },
    { key: 'user:1', type: 'hash', ttlMs: null },
    { key: 'leaderboard:weekly', type: 'zset', ttlMs: null },
    { key: '"cache:\\xff\\xfe"', type: 'stream', ttlMs: null }
  ],
  write: 'allowed' as const,
  writeProtected: false
};

const importKeysModal = modal('import-into-collection', {
  connectionId: SESSIONS_REDIS.id,
  dbName: '9',
  collectionName: 'db9',
  redis: { database: 9 }
});

/** Import Keys into a Redis database after a pick. */
export const ImportRedisKeys: StoryObj = scene({
  world: { 'providerProfiles.list': [SESSIONS_REDIS_SUMMARY], 'redisImport.preview': KEYS_PREVIEW },
  steps: [importKeysModal, click('[data-testid="file-location-browse"]'), wait(300)]
});

/** The same window on a read-only connection: Start is off, and the line says why. */
export const ImportRedisKeysReadOnly: StoryObj = scene({
  world: {
    'providerProfiles.list': [SESSIONS_REDIS_SUMMARY],
    'redisImport.preview': { ...KEYS_PREVIEW, write: 'read-only' as const }
  },
  steps: [importKeysModal, click('[data-testid="file-location-browse"]'), wait(300)]
});

/** Replace's confirm, reached through the window's own flow. */
export const ImportRedisKeysReplaceConfirm: StoryObj = scene({
  world: {
    'providerProfiles.list': [SESSIONS_REDIS_SUMMARY],
    'redisImport.preview': KEYS_PREVIEW,
    'redisImport.prepare': {
      token: 'review-token',
      expiresAt: 0,
      mode: 'replace' as const,
      keys: 120,
      existing: 12,
      unknown: 0,
      refusal: null,
      checked: 120,
      counted: 'all' as const,
      reasons: ['import-replace'],
      reasonLabels: ['an import that replaces keys that exist'],
      writeProtected: false,
      connectionName: 'Sessions',
      database: 9
    }
  },
  steps: [
    importKeysModal,
    click('[data-testid="file-location-browse"]'),
    wait(300),
    click('[aria-label="Keys that exist"]'),
    click('[data-testid="redis-import-mode-option-upsert"]'),
    click('[data-testid="import-start"]'),
    wait(300)
  ]
});

/** Export Database on PostgreSQL: views start unchecked, since each runs its query. */
export const ExportSqlDatabase: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'sqlExport.listTables': {
      tables: [
        { schema: 'sales', name: 'customers', kind: 'table' },
        { schema: 'sales', name: 'open_orders', kind: 'view' },
        { schema: 'sales', name: 'orders', kind: 'table' },
        { schema: 'stats', name: 'daily_revenue', kind: 'materialized-view' }
      ],
      capped: false
    }
  },
  steps: [
    modal('export-database', {
      connectionId: ANALYTICS_ID,
      dbName: 'shop',
      sql: { providerId: 'postgresql' }
    })
  ]
});

/** After a file pick: format and collection name come from the file. */
export const ImportCollection: StoryObj = scene({
  steps: [
    modal('import-collection', { connectionId: PRODUCTION.id, dbName: 'shop' }),
    click('[data-testid="file-location-browse"]'),
    wait(300)
  ]
});

/** The drop-insert warning. */
export const ImportCollectionDropInsert: StoryObj = scene({
  steps: [
    modal('import-collection', { connectionId: PRODUCTION.id, dbName: 'shop' }),
    click('[data-testid="import-write-mode"] [role="combobox"]'),
    click('[data-testid="import-write-mode-option-drop-insert"]'),
    wait(200)
  ]
});

/** Import Collection while it runs. */
export const ImportCollectionRunning: StoryObj = scene({
  world: { 'import.importFromCSV': NEVER_RESOLVE, 'import.importFromJSON': NEVER_RESOLVE },
  steps: [
    modal('import-collection', { connectionId: PRODUCTION.id, dbName: 'shop' }),
    click('[data-testid="file-location-browse"]'),
    wait(200),
    click('[data-testid="import-start"]'),
    wait(200)
  ]
});

export const ImportIntoCollection: StoryObj = scene({
  steps: [
    modal('import-into-collection', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'customers'
    })
  ]
});

/** The table of the SQL import scenes. */
const ORDERS_TABLE = {
  version: 1 as const,
  providerId: 'postgresql' as const,
  kind: 'table' as const,
  database: 'shop',
  schema: 'sales',
  name: 'orders'
};

/** The preview of `orders.csv` against `sales.orders`: a field left out, a required column too. */
const ORDERS_PREVIEW = {
  fields: ['order_id', 'Customer', 'total_cents', 'placed', 'notes'],
  sample: [['10023', 'Ada Lovelace', '129900', '2026-10-25 14:30:00+00', null]],
  table: {
    columns: [
      {
        name: 'order_id',
        type: 'bigint',
        nullable: false,
        hasDefault: false,
        inKey: true,
        refusal: null
      },
      {
        name: 'customer',
        type: 'text',
        nullable: false,
        hasDefault: false,
        inKey: false,
        refusal: null
      },
      {
        name: 'customer_id',
        type: 'integer',
        nullable: false,
        hasDefault: false,
        inKey: false,
        refusal: null
      },
      {
        name: 'total_cents',
        type: 'bigint',
        nullable: true,
        hasDefault: false,
        inKey: false,
        refusal: null
      },
      {
        name: 'placed',
        type: 'timestamp with time zone',
        nullable: false,
        hasDefault: true,
        inKey: false,
        refusal: null
      },
      {
        name: 'total',
        type: 'numeric(12,2)',
        nullable: true,
        hasDefault: false,
        inKey: false,
        refusal: 'total is a generated column.'
      }
    ],
    primaryKey: ['order_id'],
    fingerprint: 'fp-orders'
  },
  suggested: [
    { field: 'order_id', column: 'order_id' },
    { field: 'Customer', column: 'customer' },
    { field: 'total_cents', column: 'total_cents' },
    { field: 'placed', column: 'placed' }
  ]
};

/** Import into a PostgreSQL table after a CSV pick, with a required column unmapped. */
export const ImportSqlTable: StoryObj = scene({
  world: { ...SQL_PROFILES, 'sqlImport.preview': ORDERS_PREVIEW },
  steps: [
    modal('import-into-collection', {
      connectionId: ANALYTICS_ID,
      dbName: 'shop',
      collectionName: 'sales.orders',
      sql: { locator: ORDERS_TABLE }
    }),
    click('[data-testid="file-location-browse"]')
  ]
});

/** The same window while Start's review runs: inputs are off. */
export const ImportSqlTableReview: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'sqlImport.preview': ORDERS_PREVIEW,
    'sqlImport.prepare': NEVER_RESOLVE
  },
  steps: [
    modal('import-into-collection', {
      connectionId: ANALYTICS_ID,
      dbName: 'shop',
      collectionName: 'sales.orders',
      sql: { locator: ORDERS_TABLE }
    }),
    click('[data-testid="file-location-browse"]'),
    // The required customer_id takes the notes field, so Start is on.
    click('[data-testid="sql-import-column-notes"] [role="combobox"]'),
    click('[data-testid="sql-import-column-notes-option-customer_id"]'),
    wait(300),
    click('[data-testid="import-start"]'),
    wait(300)
  ]
});

/** The operation ID the covered scene's import was started with: its operations list holds it. */
let coveredImportId: string | null = null;

/** The same window after another window covered it and closed. */
export const ImportSqlTableCovered: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'sqlImport.preview': ORDERS_PREVIEW,
    'sqlImport.prepare': {
      token: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
      expiresAt: 0,
      text: 'INSERT INTO "sales"."orders" (order_id) VALUES (NULL)',
      command: 'INSERT',
      statementClass: 'dml',
      reasons: [],
      reasonLabels: [],
      writeProtected: false,
      connectionName: 'Analytics',
      database: 'shop',
      schema: 'sales'
    },
    'sqlImport.start': (input: { operationId: string }) => {
      coveredImportId = input.operationId;
      return { operationId: input.operationId };
    },
    'operations.listOperations': (): OperationInfo[] =>
      coveredImportId === null
        ? []
        : [
            {
              id: coveredImportId,
              kind: 'import',
              title: 'Import CSV into sales.orders',
              progress: 40,
              progressDescription: 'Imported 2,000 rows',
              status: 'running',
              createdAt: new Date(0).toISOString(),
              cancellable: true
            }
          ]
  },
  steps: [
    modal('import-into-collection', {
      connectionId: ANALYTICS_ID,
      dbName: 'shop',
      collectionName: 'sales.orders',
      sql: { locator: ORDERS_TABLE }
    }),
    click('[data-testid="file-location-browse"]'),
    // The required customer_id takes the notes field, so Start is on.
    click('[data-testid="sql-import-column-notes"] [role="combobox"]'),
    click('[data-testid="sql-import-column-notes-option-customer_id"]'),
    wait(300),
    click('[data-testid="import-start"]'),
    wait(300),
    // Another window covers the import window, then closes.
    modal('hotkeys', {}),
    wait(300),
    click('[aria-label="Close modal"]'),
    wait(800)
  ]
});

/** The preview of `hits.csv` against ClickHouse's `events.hits`: no upsert, a computed column. */
const HITS_PREVIEW = {
  fields: ['id', 'url', 'at'],
  sample: [['1', 'https://example.com/', '2026-10-25 14:30:00']],
  table: {
    columns: [
      {
        name: 'id',
        type: 'UInt64',
        nullable: false,
        hasDefault: false,
        inKey: true,
        refusal: null
      },
      {
        name: 'url',
        type: 'String',
        nullable: false,
        hasDefault: false,
        inKey: false,
        refusal: null
      },
      {
        name: 'at',
        type: "DateTime('UTC')",
        nullable: false,
        hasDefault: true,
        inKey: false,
        refusal: null
      },
      {
        name: 'day',
        type: 'Date',
        nullable: false,
        hasDefault: false,
        inKey: false,
        refusal: 'day is a MATERIALIZED column: the server computes it.'
      }
    ],
    primaryKey: ['id'],
    fingerprint: 'fp-hits',
    upsertDisabled:
      'ClickHouse has no upsert. Import into a ReplacingMergeTree table with Insert to replace rows by key.'
  },
  suggested: [
    { field: 'id', column: 'id' },
    { field: 'url', column: 'url' },
    { field: 'at', column: 'at' }
  ]
};

/** Import into a ClickHouse table: Upsert off with its reason. */
export const ImportClickhouseTable: StoryObj = scene({
  world: { ...EVENTS_LISTED, 'sqlImport.preview': HITS_PREVIEW },
  steps: [
    modal('import-into-collection', {
      connectionId: EVENTS_CH_ID,
      dbName: 'events',
      collectionName: 'hits',
      sql: { locator: HITS_DESCRIPTION.locator }
    }),
    click('[data-testid="file-location-browse"]')
  ]
});

/** The Analytics `sales.orders` table, as Generate Data's window opens on it. */
const GENERATE_ORDERS = {
  connectionId: ANALYTICS_ID,
  dbName: 'shop',
  collectionName: 'sales.orders',
  sql: {
    locator: {
      version: 1 as const,
      providerId: 'postgresql' as const,
      kind: 'table' as const,
      database: 'shop',
      schema: 'sales',
      name: 'orders'
    }
  }
};

/** Generate Data on a PostgreSQL table, with a foreign key picking parent rows. */
export const GenerateSqlTable: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'sqlGenerate.describe': ORDERS_GENERATE,
    'sqlGenerate.preview': previewOf
  },
  steps: [
    modal('generate-data', GENERATE_ORDERS),
    click('[data-testid="generate-field-expand-customer_id"]'),
    click('[data-testid="generate-field-expand-email"]'),
    wait(1200)
  ]
});

/** A jsonb sub-tree and a `text[]` array editor. */
export const GenerateSqlTableSubTree: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'sqlGenerate.describe': ORDERS_GENERATE,
    'sqlGenerate.preview': previewOf
  },
  steps: [
    modal('generate-data', GENERATE_ORDERS),
    click('[data-testid="generate-field-expand-tags"]'),
    click('[data-testid="generate-field-expand-meta"]'),
    click('[aria-label="Add field to fields"]'),
    wait(1200)
  ]
});

/** A nullable compound foreign key: its Null % is locked at 0. */
export const GenerateSqlTableCompoundKey: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'sqlGenerate.describe': SHIPMENTS_GENERATE,
    'sqlGenerate.preview': previewOf
  },
  steps: [
    modal('generate-data', {
      ...GENERATE_ORDERS,
      collectionName: 'sales.shipments',
      sql: { locator: { ...GENERATE_ORDERS.sql.locator, name: 'shipments' } }
    }),
    // Four columns: every row opens by default.
    wait(1200)
  ]
});

/** Generate Data on a ClickHouse table. */
export const GenerateClickhouseTable: StoryObj = scene({
  world: {
    ...EVENTS_LISTED,
    'sqlGenerate.describe': HITS_GENERATE,
    'sqlGenerate.preview': previewOf
  },
  steps: [
    modal('generate-data', {
      connectionId: EVENTS_CH_ID,
      dbName: 'events',
      collectionName: 'hits',
      sql: { locator: HITS_DESCRIPTION.locator }
    }),
    wait(1200)
  ]
});

/** A refused generation: the foreign key's parent has no rows. */
export const GenerateSqlTableRefused: StoryObj = scene({
  world: {
    ...SQL_PROFILES,
    'sqlGenerate.describe': INVOICES_GENERATE,
    'sqlGenerate.preview': previewOf
  },
  steps: [
    modal('generate-data', {
      connectionId: ANALYTICS_ID,
      dbName: 'shop',
      collectionName: 'billing.invoices',
      sql: {
        locator: {
          version: 1,
          providerId: 'postgresql',
          kind: 'table',
          database: 'shop',
          schema: 'billing',
          name: 'invoices'
        }
      }
    }),
    wait(400)
  ]
});

export const ImportDatabase: StoryObj = scene({
  steps: [modal('import-database', { connectionId: PRODUCTION.id, dbName: 'shop' })]
});

/** An export running, with `Cancel Export` alone in the footer. */
export const ExportProgress: StoryObj = scene({
  steps: [
    modal('export-query-progress', {
      tabId: ACTIVE_TAB_ID,
      format: 'csv',
      filePath: 'C:\\Users\\lena\\Documents\\orders-2026-08-30.csv',
      grant: 'story-grant',
      options: { csvDelimiter: ',', csvFlattenArrays: true }
    })
  ]
});

export const Snippets: StoryObj = scene({ steps: [modal('snippets', {})] });

export const EditFavorite: StoryObj = scene({
  steps: [
    modal('edit-favorite', {
      favoriteQueryId: 'fav-slow-orders',
      currentName: 'Slow orders (last 24h)',
      currentDescription: 'The morning check: orders that took over a second to place.',
      connectionName: PRODUCTION.name,
      connectionColor: PRODUCTION.color
    })
  ]
});

/** Two versions of the same order, four fields apart. */
export const DocumentDiff: StoryObj = scene({
  steps: [
    modal('document-diff', {
      documents: [
        SINGLE_ORDER,
        { ...SINGLE_ORDER, status: 'delivered', tags: ['priority'], couponCode: 'LATE10' }
      ]
    })
  ]
});

export const Hotkeys: StoryObj = scene({ steps: [modal('hotkeys', {})] });

/** The operation log, including a failed import and a cancelled export. */
export const Logs: StoryObj = scene({ steps: [modal('logs', {})] });

/** The same window with a row selected, so the detail pane has something in it. */
export const LogsDetail: StoryObj = scene({ steps: [modal('logs', { initialLogId: 'log-3' })] });

/** The operation log while its count is on its way: no count, rather than 0 operations. */
export const LogsCountLoading: StoryObj = scene({
  world: { 'operationLogs.countActivities': NEVER_RESOLVE },
  steps: [modal('logs', {})]
});

/** A PostgreSQL read in the log, with the database type filter. */
export const LogsPostgresql: StoryObj = scene({
  world: {
    'operationLogs.listActivities': OPERATION_LOG_PAGE_WITH_SQL,
    'operationLogs.countActivities': OPERATION_LOG_PAGE_WITH_SQL.rows.length,
    'operationLogs.activityFacets': OPERATION_LOG_FACETS_WITH_SQL,
    'operationLogs.getActivity': (input: { logId: string }) => operationLogDetailWithSql(input)
  },
  steps: [modal('logs', { initialLogId: 'log-pg' })]
});

// Operation Logs: connection rows.

/** Five engines in one history, with counts on the filters. */
export const LogsMixedEngines: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  steps: [modal('logs', {})]
});

/** The Connections view: every connection row flat, with "Opened for a query" on a child. */
export const LogsConnectionAttempts: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  steps: [modal('logs', { initialFilter: { viewId: 'connections' } })]
});

/** A root open with a running reconnect nested under it. */
export const LogsNested: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  steps: [modal('logs', {}), click('[data-testid="logs-row-chevron"]')]
});

export const LogsNestedLight: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  themeId: 'monghoul-light',
  steps: [modal('logs', {}), click('[data-testid="logs-row-chevron"]')]
});

/** A query's detail: its Connection block with three attempts, and its steps with a cut one. */
export const LogsAttemptTimeline: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  steps: [modal('logs', { initialLogId: 'lq-orders' })]
});

export const LogsAttemptTimelineLight: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  themeId: 'monghoul-light',
  steps: [modal('logs', { initialLogId: 'lq-orders' })]
});

/** A failed open of a saved profile: "Failed while signing in" and Open connection settings. */
export const LogsFailedConnection: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  // A connection row is hidden by default: the scene shows them first.
  steps: [modal('logs', { initialLogId: FAILED_OPEN_ID }), click('[data-testid="logs-show-minor"]')]
});

/** An unsaved test: no profile, so Copy summary is its only action. */
export const LogsUnsavedTest: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  // A connection row is hidden by default: the scene shows them first.
  steps: [
    modal('logs', { initialLogId: UNSAVED_TEST_ID }),
    click('[data-testid="logs-show-minor"]')
  ]
});

/** One run's attempts: 50 of 2,000 with counts and the "Attempts of" chip. */
export const LogsCountsAndFilters: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  steps: [
    modal('logs', { initialFilter: { viewId: 'connections', parentOperationId: 'lq-storm' } })
  ]
});

/** Shoot at `--width 480`: the list alone, full width, with no splitter. */
export const LogsNarrow: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  steps: [modal('logs', {})]
});

/** Shoot at `--width 480`: a row opened, its detail in the list's place with Back. */
export const LogsNarrowDetail: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  steps: [modal('logs', {}), click('[data-testid="logs-row"]')]
});

export const LogsNarrowDetailLight: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  themeId: 'monghoul-light',
  steps: [modal('logs', {}), click('[data-testid="logs-row"]')]
});

/** 50 rows of a history of 100,000, in the virtual list, with the pager. */
export const LogsLargeHistory: StoryObj = scene({
  world: LARGE_HISTORY_WORLD,
  steps: [modal('logs', {})]
});

/** The Failed connections view with nothing in it says what would show there. */
export const LogsEmptyFailedConnections: StoryObj = scene({
  world: NO_FAILED_CONNECTIONS_WORLD,
  steps: [modal('logs', { initialFilter: { viewId: 'failed-connections' } })]
});

/** The More menu: the two exports of the filtered result and the captured-requests tick. */
export const LogsExportMenu: StoryObj = scene({
  world: CONNECTION_LOGS_WORLD,
  steps: [modal('logs', {}), click('[data-testid="logs-more-btn"]')]
});

export const AiActivity: StoryObj = scene({ steps: [modal('ai-activity', {})] });

/** AI Activity with a row selected: the detail pane beside the list. */
export const AiActivitySelected: StoryObj = scene({
  steps: [modal('ai-activity', {}), click('[data-testid="logs-ai-row"]'), wait(200)]
});

/** No assistant has ever called a tool: the count is zero, so the window says how to start. */
export const AiActivityEmpty: StoryObj = scene({
  world: { 'mcp.activityCount': 0, 'mcp.getActivity': [] },
  steps: [modal('ai-activity', {})]
});

/** The count and the list still loading: the list frame with its loading line, not "no activity". */
export const AiActivityLoading: StoryObj = scene({
  world: { 'mcp.activityCount': NEVER_RESOLVE, 'mcp.getActivity': NEVER_RESOLVE },
  steps: [modal('ai-activity', {})]
});

/** The count and the list failed: the list frame with the failure and Try again. */
export const AiActivityFailed: StoryObj = scene({
  world: {
    'mcp.activityCount': mockError('The sidecar did not answer.'),
    'mcp.getActivity': mockError('The sidecar did not answer.')
  },
  steps: [modal('ai-activity', {})]
});

export const Mcp: StoryObj = scene({ steps: [modal('mcp', {})] });

/** Setup after a Start the sidecar refused: the choices stay, and the Start step says why. */
export const McpStartFailed: StoryObj = scene({
  world: { 'mcp.updateSettings': mockError('The settings store is read-only.') },
  steps: [
    modal('mcp', {}),
    click('[data-testid="mcp-start-access"]'),
    scrollTo('[data-testid="mcp-start-error"]')
  ]
});

/** "Limit AI access" with PostgreSQL, ClickHouse and Redis rows open. */
export const McpScopeSql: StoryObj = scene({
  world: {
    ...ANALYTICS_LISTED,
    'providerProfiles.list': [
      ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
      ANALYTICS_SUMMARY,
      EVENTS_CH_SUMMARY,
      SESSIONS_REDIS_SUMMARY
    ],
    'providerProfiles.get': (input: { connectionId: string }) =>
      input.connectionId === ANALYTICS_ID
        ? ANALYTICS_POSTGRESQL
        : input.connectionId === EVENTS_CH_ID
          ? EVENTS_CLICKHOUSE
          : input.connectionId === SESSIONS_REDIS.id
            ? SESSIONS_REDIS
            : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
    'providerCatalog.listCachedDatabases': (input: { providerId: string }) =>
      input.providerId === 'postgresql'
        ? [
            { connectionId: ANALYTICS_ID, name: 'analytics' },
            { connectionId: ANALYTICS_ID, name: 'shop' }
          ]
        : input.providerId === 'redis'
          ? // The cache orders names as text; the picker shows them by number.
            ['0', '1', '10', '2'].map((name) => ({ connectionId: SESSIONS_REDIS.id, name }))
          : [
              { connectionId: EVENTS_CH_ID, name: 'events' },
              { connectionId: EVENTS_CH_ID, name: 'events_archive' }
            ],
    'mcp.getSettings': {
      ...MCP_SETTINGS_OFF,
      scope: {
        mode: 'selected',
        connections: [
          { connectionId: ANALYTICS_ID, databases: ['analytics'] },
          { connectionId: EVENTS_CH_ID, databases: ['events'] },
          { connectionId: SESSIONS_REDIS.id, databases: ['1'] }
        ]
      }
    }
  },
  steps: [
    modal('mcp', {}),
    click(`[data-testid="mcp-scope-expand-${ANALYTICS_ID}"]`),
    click(`[data-testid="mcp-scope-expand-${EVENTS_CH_ID}"]`),
    click(`[data-testid="mcp-scope-expand-${SESSIONS_REDIS.id}"]`),
    scrollTo(`[data-testid="mcp-scope-database-${SESSIONS_REDIS.id}-10"]`)
  ]
});

/** AI Access with the server running. */
export const McpRunning: StoryObj = scene({
  world: { 'mcp.getSettings': MCP_SETTINGS_ON },
  steps: [modal('mcp', {})]
});

/** Running, on a launch that cannot read the saved token: every assistant is refused. */
export const McpTokenUnreadable: StoryObj = scene({
  world: { 'mcp.getSettings': { ...MCP_SETTINGS_ON, token: '', tokenUnreadable: true } },
  steps: [modal('mcp', {})]
});

/** On, but the server could not bind a port: the reason and Retry, never "Starting…". */
export const McpServerFailed: StoryObj = scene({
  world: {
    'mcp.getSettings': {
      ...MCP_SETTINGS_ON,
      activePort: null,
      url: '',
      activeSessions: 0,
      activeClients: [],
      server: {
        state: 'failed',
        reason:
          'Port 7778 is in use or blocked, and no other port could be opened. The system said: Failed to start server. Is port 0 in use?'
      }
    }
  },
  steps: [modal('mcp', {})]
});

/** Running, with damaged saved tool switches and permissions: both act at their strictest. */
export const McpSettingsUnreadable: StoryObj = scene({
  world: {
    'mcp.getSettings': {
      ...MCP_SETTINGS_ON,
      toolPolicy: { workspace: 'ask', appDelete: 'ask', database: 'ask' },
      unreadable: ['blockedTools', 'toolPolicy']
    }
  },
  steps: [modal('mcp', {})]
});

/** The connect details opened through the real toggle; other opens start collapsed. */
export const McpRunningConnect: StoryObj = scene({
  world: { 'mcp.getSettings': MCP_SETTINGS_ON },
  steps: [modal('mcp', {}), click('[data-testid="mcp-connect-toggle"]')]
});

/** After an upgrade that marked tools: the review notice. */
export const McpToolsToReview: StoryObj = scene({
  world: { 'mcp.getSettings': MCP_SETTINGS_REVIEW, 'mcp.listToolCategories': MCP_TOOL_CATEGORIES },
  steps: [modal('mcp', {})]
});

/** The same, with the Tools section and the Pinned collections group open: the marked row. */
export const McpToolMarked: StoryObj = scene({
  world: { 'mcp.getSettings': MCP_SETTINGS_REVIEW, 'mcp.listToolCategories': MCP_TOOL_CATEGORIES },
  steps: [
    modal('mcp', {}),
    click('[data-testid="mcp-tools-toggle"]'),
    click('[data-testid="mcp-category-expand-pinned"]'),
    // The marked row is below the fold.
    scrollTo('[data-testid="mcp-tool-review-pin_set"]')
  ]
});

/** Open on a saved query with no connection: pick one; the query does not run. */
export const PickConnection: StoryObj = scene({
  steps: [modal('pick-connection', { purpose: 'open', favoriteId: 'fav-archived-refunds' })]
});

/** An approved query the user edited before it ran, with its operation. */
export const AiActivityEditedReview: StoryObj = scene({
  steps: [modal('ai-activity', { initialActivityId: 'act-0' })]
});

export const ReportIssue: StoryObj = scene({ steps: [modal('report-issue', {})] });

export const RenamePanel: StoryObj = scene({
  steps: [modal('rename-panel', { panelId: 'panel-main', currentName: 'Writes' })]
});

/** The confirmation dialog, outside the registry, in the four shapes the app uses. */
export const ConfirmDestructive: StoryObj = scene({
  steps: [
    confirm({
      title: 'Drop collection',
      message: 'Drop "orders" from Production / shop? Every document in it is removed.',
      confirmLabel: 'Drop Collection'
    })
  ]
});

/**
 * The same drop on a write-protected target: the strip above the question, as `adminProtection()`
 * builds it.
 */
export const ConfirmProtectedDrop: StoryObj = scene({
  steps: [
    confirm({
      title: 'Delete Collection',
      message:
        'Are you sure you want to delete the collection "orders" from database "shop" on ' +
        'connection "Production"? This cannot be undone.',
      protection: { connectionName: 'Production', dbName: 'shop', collectionName: 'orders' },
      variant: 'danger'
    })
  ]
});

/** A bulk delete — the label carries the count, which is the number people check twice. */
export const ConfirmBulkDelete: StoryObj = scene({
  steps: [
    confirm({
      title: 'Delete documents',
      message: 'Delete 1,284 documents matching this query? This cannot be undone from Monghoul.',
      confirmLabel: 'Delete 1,284'
    })
  ]
});

/** `variant: 'primary'` — the same dialog when what it asks is not destructive. */
export const ConfirmPrimary: StoryObj = scene({
  steps: [
    confirm({
      title: 'Unsaved changes',
      message: 'This tab has edits that have not been run. Close it anyway?',
      confirmLabel: 'Close Without Saving',
      variant: 'primary'
    })
  ]
});

/** The three-button shape: a tertiary escape hatch on the left, away from both answers. */
export const ConfirmWithTertiary: StoryObj = scene({
  steps: [
    confirm({
      title: 'Write protection',
      message:
        'Production is write-protected. Running this query will modify 42 documents in "orders".',
      confirmLabel: 'Run Anyway',
      tertiaryLabel: 'Review the query',
      onTertiary: () => {}
    })
  ]
});

/** The review of a PostgreSQL grid batch, in server order. */
const REVIEW: MutationReviewView = {
  relation: 'sales.orders',
  // The table's column order, as the grid showed it.
  columns: [
    { name: 'id', type: 'integer' },
    { name: 'customer_id', type: 'integer' },
    { name: 'status', type: 'sales.order_status' },
    { name: 'placed_at', type: 'timestamp with time zone' },
    { name: 'shipped_at', type: 'timestamp with time zone' },
    { name: 'total', type: 'numeric' },
    { name: 'note', type: 'text' }
  ],
  database: 'shop',
  connectionName: 'Demo PostgreSQL',
  counts: { updates: 2, deletes: 1, inserts: 1 },
  // Far ahead, so the shot never shows the expired state by accident.
  expiresAt: Date.parse('2100-01-01T00:00:00Z'),
  providerId: 'postgresql',
  transaction: true,
  changes: [
    {
      changeIndex: 0,
      kind: 'delete',
      target: 'id = 1042',
      cells: [],
      // The row as the loaded result shows it.
      values: [
        { column: 'id', type: 'integer', value: { kind: 'value', text: '1042' } },
        { column: 'customer_id', type: 'integer', value: { kind: 'value', text: '17' } },
        {
          column: 'status',
          type: 'sales.order_status',
          value: { kind: 'value', text: 'cancelled' }
        },
        { column: 'total', type: 'numeric', value: { kind: 'value', text: '0.00' } },
        { column: 'note', type: 'text', value: { kind: 'null' } }
      ]
    },
    {
      changeIndex: 1,
      kind: 'update',
      target: 'id = 1007',
      cells: [
        {
          column: 'status',
          type: 'sales.order_status',
          before: { kind: 'value', text: 'pending' },
          after: { kind: 'value', text: 'shipped' }
        },
        {
          column: 'shipped_at',
          type: 'timestamp with time zone',
          before: { kind: 'null' },
          after: { kind: 'value', text: '2026-10-23 14:05:00+00' }
        }
      ]
    },
    {
      changeIndex: 2,
      kind: 'update',
      target: 'id = 1019',
      cells: [
        {
          column: 'note',
          type: 'text',
          before: { kind: 'value', text: 'NULL' },
          after: { kind: 'null' }
        }
      ]
    },
    {
      changeIndex: 3,
      kind: 'insert',
      target: 'New row',
      cells: [
        {
          column: 'customer_id',
          type: 'integer',
          before: null,
          after: { kind: 'value', text: '38' }
        },
        { column: 'status', type: 'sales.order_status', before: null, after: { kind: 'default' } },
        { column: 'total', type: 'numeric', before: null, after: { kind: 'value', text: '129.90' } }
      ]
    }
  ],
  statements: [
    {
      kind: 'delete',
      sql: 'DELETE FROM ONLY "sales"."orders" WHERE "id" OPERATOR(pg_catalog.=) $1::integer AND "xmin" OPERATOR(pg_catalog.=) $2::pg_catalog.xid',
      parameters: [
        { index: 1, type: 'integer', text: '1042' },
        { index: 2, type: 'pg_catalog.xid', text: null, version: true }
      ],
      changeCount: 1
    },
    {
      kind: 'update',
      sql: 'UPDATE ONLY "sales"."orders" SET "status" = $1::sales.order_status, "shipped_at" = $2::timestamp with time zone WHERE "id" OPERATOR(pg_catalog.=) $3::integer AND "xmin" OPERATOR(pg_catalog.=) $4::pg_catalog.xid',
      parameters: [
        { index: 1, type: 'sales.order_status', text: 'shipped' },
        { index: 2, type: 'timestamp with time zone', text: '2026-10-23 14:05:00+00' },
        { index: 3, type: 'integer', text: '1007' },
        { index: 4, type: 'pg_catalog.xid', text: null, version: true }
      ],
      changeCount: 1
    },
    {
      kind: 'update',
      sql: 'UPDATE ONLY "sales"."orders" SET "note" = $1::text WHERE "id" OPERATOR(pg_catalog.=) $2::integer AND "xmin" OPERATOR(pg_catalog.=) $3::pg_catalog.xid',
      parameters: [
        { index: 1, type: 'text', text: null },
        { index: 2, type: 'integer', text: '1019' },
        { index: 3, type: 'pg_catalog.xid', text: null, version: true }
      ],
      changeCount: 1
    },
    {
      kind: 'insert',
      sql: 'INSERT INTO "sales"."orders" ("customer_id", "status", "total") VALUES ($1::integer, DEFAULT, $2::numeric)',
      parameters: [
        { index: 1, type: 'integer', text: '38' },
        { index: 2, type: 'numeric', text: '129.90' }
      ],
      changeCount: 1
    }
  ]
};

export const PostgresqlMutationReview: StoryObj = scene({
  steps: [mutationReview(REVIEW), scrollTo('[data-testid="review-apply"]')]
});

/** The same review with its SQL and parameters open. */
export const PostgresqlMutationReviewSql: StoryObj = scene({
  steps: [
    mutationReview(REVIEW),
    click('[data-testid="mutation-review"] details > summary'),
    scrollTo('[data-testid="review-sql 3"]')
  ]
});

/** A review whose preview ended while it was open: Apply turns into Review again. */
export const PostgresqlMutationReviewExpired: StoryObj = scene({
  steps: [mutationReview({ ...REVIEW, expiresAt: 0 }), scrollTo('[data-testid="review-apply"]')]
});

/** The review of a ClickHouse grid batch: each stage commits on its own. */
export const ClickhouseMutationReview: StoryObj = scene({
  steps: [mutationReview(CLICKHOUSE_REVIEW), scrollTo('[data-testid="review-apply"]')]
});

/** The same review with its stages open: each stage's SQL with its literals, in run order. */
export const ClickhouseMutationReviewSql: StoryObj = scene({
  steps: [
    mutationReview(CLICKHOUSE_REVIEW),
    click('[data-testid="mutation-review"] details > summary'),
    scrollTo('[data-testid="review-sql 2"]')
  ]
});

/** A table over 10 GiB: the note on the rewrite of every part that holds a changed row. */
export const ClickhouseMutationReviewLargeTable: StoryObj = scene({
  steps: [
    mutationReview({ ...CLICKHOUSE_REVIEW, largeTable: true }),
    scrollTo('[data-testid="review-apply"]')
  ]
});

/** A user who cannot read the row policies: the note on rows a policy may hide. */
export const ClickhouseMutationReviewRowPolicy: StoryObj = scene({
  steps: [
    mutationReview({ ...CLICKHOUSE_REVIEW, rowPolicyUnread: true }),
    scrollTo('[data-testid="review-apply"]')
  ]
});

/** A ClickHouse review whose preview ended: Apply turns into Review again. */
export const ClickhouseMutationReviewExpired: StoryObj = scene({
  steps: [
    mutationReview({ ...CLICKHOUSE_REVIEW, expiresAt: 0 }),
    scrollTo('[data-testid="review-apply"]')
  ]
});

/** MongoDB's tree select on Edit, with hidden databases, collections and stale names. */
const PRODUCTION_RULES: ConnectionData = {
  ...PRODUCTION,
  dbFilterMode: 'ignore',
  filteredDatabases: ['admin', 'analytics', 'old_archive'],
  collectionFilterMode: 'ignore',
  filteredCollections: ['reviews'],
  childFilters: [{ path: ['shop'], mode: 'ignore', names: ['sessions', 'audit_log', 'tmp_import'] }]
};
export const ConnectionTreeSelect: StoryObj = scene({
  world: profileRoutesOf([{ ...PRODUCTION, ...PRODUCTION_RULES }, ...CONNECTIONS.slice(1)]),
  steps: [
    modal('edit-connection', {
      mode: 'edit',
      profile: profileViewOf(PRODUCTION_RULES),
      section: 'filter'
    }),
    wait(300),
    click(`[data-testid='tree-toggle-tf:["shop"]']`),
    wait(300)
  ]
});

/** PostgreSQL's tree select with its schema level. */
export const ConnectionTreeSelectPostgresql: StoryObj = scene({
  world: {
    ...ANALYTICS_LISTED,
    'uiState.getProviderState': {
      tree: {
        ...DEFAULT_POSTGRESQL_TREE,
        childFilters: [
          { path: ['warehouse'], mode: 'ignore', names: ['public'] },
          { path: ['warehouse', 'sales'], mode: 'ignore', names: ['events'] }
        ]
      },
      navigation: null
    }
  },
  steps: [
    modal('edit-connection', { mode: 'edit', profile: ANALYTICS_POSTGRESQL, section: 'filter' }),
    wait(400),
    click(`[data-testid='tree-toggle-tf:["warehouse"]']`),
    wait(300),
    click(`[data-testid='tree-toggle-tf:["warehouse","sales"]']`),
    wait(300)
  ]
});

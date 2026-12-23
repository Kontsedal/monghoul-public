/**
 * The committed v1 store fixtures (`tests/fixtures/v1Stores/`), opened the way 1.14.1 opens one.
 *
 * These cases describe v1, not v2: they pin what a 1.14.1 launch does to every store format and
 * secret format that the v2 migration has to upgrade from, and the migration has to keep the
 * outcomes asserted here. Every case works on an in-memory or temporary copy; none writes a
 * fixture file.
 *
 * The launch is reproduced from its parts: `createTables`, `migrateSchema` (from the frozen copy
 * of tag v1.14.1 in `tests/helpers/v1Launch.ts`, because the app no longer has them), then the
 * secrets sweep in the states that run it (`app.ts`). The sweep and the repositories that read
 * the data back come from this checkout. The device ID comes from the store itself
 * (`ui_state.device_id`), as `app.ts` reads it.
 *
 * The sweep and the connections repository read the identity columns `provider_id` and
 * `config_revision`, and a profile edit writes `stage_edits`, so `withIdentity` adds them through
 * the stage first. The stage adds the identity columns with their defaults and `stage_edits`
 * with none, and changes no other byte.
 */
import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import { fingerprintOf } from '@sidecar/platform/secrets/secretKey';
import { createSecretsProvider, type SecretsProvider } from '@sidecar/platform/secrets/secrets';
import * as schema from '@sidecar/platform/storage/schema';
import { migrateSecrets } from '@sidecar/platform/storage/secretsMigration';
import { connectionsIdentityStage } from '@sidecar/platform/storage/stages/connectionsIdentity';
import { favoriteViewColumnsStage } from '@sidecar/platform/storage/stages/favoriteViewColumns';
import { mongodbStageEditsStage } from '@sidecar/platform/storage/stages/mongodbStageEdits';
import { FavoriteQueriesRepository } from '@sidecar/sidebar/favoriteQueriesRepository';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  TEST_DEVICE_ID,
  testKeyInfo,
  testRootKey,
  testSecretsProvider
} from '@tests/helpers/secrets';
import { structure } from '@tests/helpers/store/sqliteSchema';
import {
  createTables,
  migrateSchema,
  V1_LAUNCH_SOURCES,
  V1_LAUNCH_TAG
} from '@tests/helpers/v1Launch';
import { drizzle } from 'drizzle-orm/bun-sqlite';

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');

interface ManifestEntry {
  file: string;
  tag: string;
  kind: 'format' | 'seeded';
  secrets: string;
  sha256: string;
  members?: string[];
  seeded?: string[];
  absent?: string[];
}
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: ManifestEntry[];
};
const formats = manifest.fixtures.filter((f) => f.kind === 'format');

/** A fixture loaded into a database, as the file the release left on disk. */
function load(file: string, into: Database = new Database(':memory:')): Database {
  into.exec('PRAGMA foreign_keys = OFF');
  into.exec(`BEGIN;\n${readFileSync(join(FIXTURES, file), 'utf8')}\nCOMMIT;`);
  into.exec('PRAGMA foreign_keys = ON');
  return into;
}

/**
 * The identity columns today's sweep and connections repository read, added through the stage
 * itself. A no-op when the store has them already.
 */
function withIdentity(sqlite: Database): Database {
  const columns = sqlite.query('PRAGMA table_info(connections)').all() as { name: string }[];
  if (!columns.some((column) => column.name === 'provider_id')) {
    connectionsIdentityStage.apply(sqlite);
  }
  if (!columns.some((column) => column.name === 'stage_edits')) {
    mongodbStageEditsStage.apply(sqlite);
  }
  return sqlite;
}

/** What a 1.14.1 launch does to the schema of a store it opens, through the frozen copy. */
function launch(sqlite: Database): Database {
  createTables(sqlite);
  migrateSchema(sqlite);
  return sqlite;
}

function deviceIdOf(sqlite: Database): string {
  const row = sqlite.query('SELECT device_id FROM ui_state WHERE id = 1').get() as {
    device_id: string | null;
  } | null;
  return row?.device_id ?? '';
}

/** Rows written under root key 1, read by a launch that received root key 2. */
function arrivingWrongKey(deviceId: string): SecretsProvider {
  return createSecretsProvider({
    getDeviceId: async () => deviceId,
    getStoredFingerprint: async () => fingerprintOf(testRootKey(1)),
    keyInfo: testKeyInfo(2)
  });
}

const repository = (sqlite: Database, secrets: SecretsProvider) =>
  new ConnectionsRepository(drizzle(withIdentity(sqlite), { schema }), secrets);

async function secretsOf(sqlite: Database, secrets: SecretsProvider) {
  const all = await repository(sqlite, secrets).getAll();
  const stored = sqlite.query('SELECT id FROM connections').all() as { id: string }[];
  const scram = all.find((c) => c.id === 'fixture-conn-scram');
  const aws = all.find((c) => c.id === 'fixture-conn-aws');
  return {
    unread: stored.filter((row) => !all.some((c) => c.id === row.id)).map((row) => row.id),
    uri: scram?.uri,
    password: scram?.password,
    sshPassword: scram?.sshConfig?.password,
    awsSecret: aws?.awsSecretAccessKey,
    awsToken: aws?.awsSessionToken
  };
}

const READABLE = {
  unread: [],
  uri: 'mongodb://fixture-user@127.0.0.1:27017/?authSource=admin',
  password: 'fixture-password-a',
  sshPassword: 'fixture-ssh-secret',
  awsSecret: 'fixture-aws-secret',
  awsToken: 'fixture-aws-token'
};

const sealedSecrets = (sqlite: Database) =>
  sqlite.query('SELECT id, auth_config, ssh_config FROM connections ORDER BY id').all();

/** The 1.14.1 launch plus its secrets sweep, as `app.ts` runs them for this state. */
async function launchWithSweep(
  sqlite: Database,
  state: 'legacy' | 'keychain'
): Promise<SecretsProvider> {
  withIdentity(launch(sqlite));
  const secrets = testSecretsProvider(state, deviceIdOf(sqlite));
  migrateSecrets(
    sqlite,
    await secrets(),
    state === 'keychain' ? fingerprintOf(testRootKey(1)) : null
  );
  return secrets;
}

describe('the fixture files', () => {
  it('match the hashes in the manifest, so an edit to a fixture is visible', () => {
    for (const fixture of manifest.fixtures) {
      const text = readFileSync(join(FIXTURES, fixture.file), 'utf8');
      expect({
        file: fixture.file,
        sha256: createHash('sha256').update(text).digest('hex')
      }).toEqual({ file: fixture.file, sha256: fixture.sha256 });
    }
  });

  it('hold, in each seeded store, the schema of its own release', () => {
    // The seed writes rows only: a seeded store has the CREATE text of the format its tag is in.
    for (const fixture of manifest.fixtures.filter((f) => f.kind === 'seeded')) {
      const format = formats.find((f) => f.members?.includes(fixture.tag));
      if (!format) throw new Error(`no format fixture lists ${fixture.tag}`);
      expect({ file: fixture.file, schema: createText(load(fixture.file)) }).toEqual({
        file: fixture.file,
        schema: createText(load(format.file))
      });
    }
  });

  it('cover 18 schema formats in the 52 tags from v1.4.0 to v1.14.1', () => {
    expect(formats).toHaveLength(18);
    expect(formats[0]?.tag).toBe('v1.4.0');
    const members = formats.flatMap((f) => f.members ?? []);
    expect(members).toHaveLength(52);
    expect(members.at(-1)).toBe('v1.14.1');
  });
});

describe('every v1 store format since 1.4.0, opened by 1.14.1', () => {
  const fresh = structure(launch(new Database(':memory:')));

  for (const format of formats) {
    it(`${format.tag} ends with the columns, keys, CHECKs and indexes of a fresh 1.14.1 store`, () => {
      const store = launch(load(format.file));
      // Column ORDER differs: a column an upgrade ALTERs in comes last. Order is not compared.
      expect(structure(store)).toEqual(fresh);
      expect(store.query('PRAGMA foreign_key_check').all()).toEqual([]);
    });
  }
});

describe('the seeded stores, opened by 1.14.1', () => {
  const seeded = [
    { name: 'v1.4.19-plaintext', state: 'legacy' },
    { name: 'v1.11.0-legacy', state: 'legacy' },
    { name: 'v1.14.1-legacy', state: 'legacy' },
    { name: 'v1.14.1-keychain', state: 'keychain' }
  ] as const;

  for (const { name, state } of seeded) {
    it(`${name} keeps its saved work and preferences`, () => {
      const store = launch(load(`seeded/${name}.sql`));
      /** The first column of the first row. */
      const value = (sql: string) => store.query(sql).values()[0]?.[0];
      expect(value("SELECT code FROM favorite_queries WHERE id = 'fixture-fav-orders'")).toBe(
        'db.orders.find({ total: { $gt: 100 } })'
      );
      expect(
        value(
          "SELECT collection_name FROM pinned_collections WHERE connection_id = 'fixture-conn-scram'"
        )
      ).toBe('orders');
      expect(
        JSON.parse(String(value("SELECT data FROM tabs WHERE id = 'fixture-tab-orders'"))).code
      ).toBe("db.orders.find({ status: 'paid' }).limit(20)");
      expect(value('SELECT query_code FROM operation_logs')).toBe(
        "db.orders.find({ status: 'paid' })"
      );
      expect(value('SELECT sidebar_width FROM ui_state WHERE id = 1')).toBe(321);
    });

    it(`${name} reads its secrets back in the ${state} state, with the device ID it holds`, async () => {
      const store = load(`seeded/${name}.sql`);
      expect(deviceIdOf(store)).toBe(TEST_DEVICE_ID);
      const secrets = await launchWithSweep(store, state);
      // The URI's own password differs from the saved one on purpose: the sweep takes it out of
      // the URI and the saved password reads back, as `secretsMigration.ts` intends ("the stored
      // field wins").
      expect(await secretsOf(store, secrets)).toEqual(READABLE);
      // A v1 profile upgrades with no recorded SSH host key: its first connect asks the user
      // to trust one, and its SSH password stays.
      const scram = (await repository(store, secrets).getAll()).find(
        (c) => c.id === 'fixture-conn-scram'
      );
      expect(scram?.sshConfig?.enabled).toBe(true);
      expect(scram?.sshConfig).not.toHaveProperty('hostKey');
    });
  }

  it('a legacy store decrypts from its own file: the key comes from the device ID inside it', async () => {
    for (const name of ['v1.11.0-legacy', 'v1.14.1-legacy']) {
      const store = launch(load(`seeded/${name}.sql`));
      const fromFile = testSecretsProvider('legacy', deviceIdOf(store));
      expect((await secretsOf(store, fromFile)).password).toBe('fixture-password-a');
    }
  });

  it('the keychain store is stamped with the key it was written under', () => {
    const store = load('seeded/v1.14.1-keychain.sql');
    const stamp = store.query('SELECT secret_key_id FROM ui_state WHERE id = 1').get() as {
      secret_key_id: string;
    };
    expect(stamp.secret_key_id).toBe(fingerprintOf(testRootKey(1)));
  });
});

/** The synthetic values `scripts/lib/v1StoreChild.ts` writes for the gaps in the fixtures. */
const SCRAM = 'fixture-conn-scram';
const NOTES = '# Shop notes\n\nRefunds go through the support queue.';
const MCP_TOKEN = 'fixture-mcp-token-0001';

/** The steps the cases above already read back. */
const EARLIER_STEPS = [
  'sidebar width preference',
  'device ID in ui_state',
  'connection with password, URI credentials and SSH password',
  'connection with AWS IAM keys',
  'pinned collection',
  'query tab with source',
  'query history row'
];

const SEEDED_STORES = manifest.fixtures.filter((f) => f.kind === 'seeded');

/** One row as an object, or a clear failure when there is none. */
function rowOf(store: Database, sql: string): Record<string, any> {
  const row = store.query(sql).get() as Record<string, any> | null;
  if (!row) throw new Error(`no row for: ${sql}`);
  return row;
}

const jsonOf = (value: unknown) => JSON.parse(String(value));

/** One JSON column of one connection row, as the file holds it. */
const configOf = (store: Database, id: string, column: string) =>
  jsonOf(rowOf(store, `SELECT ${column} FROM connections WHERE id = '${id}'`)[column]);

/** A stored secret: present and not empty, in any of the three formats. */
const SEALED_OR_PLAIN = expect.stringMatching(/.+/);

/** One tab row, with its `data` JSON parsed. */
const tabOf = (store: Database, id: string): Record<string, any> & { data: any } => {
  const row = rowOf(store, `SELECT * FROM tabs WHERE id = '${id}'`);
  return { ...row, data: jsonOf(row['data']) };
};

/**
 * What each seed step left, read with SQL after a 1.14.1 launch. The secrets in these rows are
 * read in the cases below, through the repositories.
 */
const READ_BACK: Record<string, (store: Database, tag: string) => void | Promise<void>> = {
  'favorite query with result view settings': async (store) => {
    // `add` writes each JSON setting as a JSON string inside the JSON column: encoded twice.
    const row = rowOf(store, "SELECT * FROM favorite_queries WHERE id = 'fixture-fav-orders'");
    const twice = (column: string) => jsonOf(jsonOf(row[column]));
    expect(typeof jsonOf(row['pinned_columns'])).toBe('string');
    expect([twice('pinned_columns'), twice('table_config'), twice('tree_config')]).toEqual([
      ['status'],
      { sortColumn: 'total', sortDirection: 'desc' },
      { keyColWidth: 180 }
    ]);
    // The upgrade's stage unwraps them once, and the repository reads values.
    expect(favoriteViewColumnsStage.apply(store)).toMatchObject({
      pinnedColumns: 1,
      chartConfig: 1,
      tableConfig: 1,
      treeConfig: 1
    });
    expect(
      jsonOf(
        rowOf(store, "SELECT pinned_columns FROM favorite_queries WHERE id = 'fixture-fav-orders'")[
          'pinned_columns'
        ]
      )
    ).toEqual(['status']);
    const read = await new FavoriteQueriesRepository(drizzle(store, { schema })).getById(
      'fixture-fav-orders'
    );
    expect(read).toMatchObject({
      viewType: 'table',
      pinnedColumns: ['status'],
      readPreference: 'secondaryPreferred',
      chartConfig: { chartType: 'bar', xAxisField: 'status', aggregation: 'count' },
      tableConfig: { sortColumn: 'total', sortDirection: 'desc' },
      treeConfig: { keyColWidth: 180 },
      pageSize: 50
    });
  },
  'connection with an X.509 certificate and passphrase': (store) => {
    expect(configOf(store, 'fixture-conn-x509', 'auth_config')).toEqual({
      method: 'x509',
      x509CertificatePath: '/fixtures/certs/client.pem',
      x509CertificatePassphrase: SEALED_OR_PLAIN
    });
    expect(configOf(store, 'fixture-conn-x509', 'ssl_config').caCertificatePath).toBe(
      '/fixtures/certs/ca.pem'
    );
  },
  'connection with a Kerberos principal and service name': (store) => {
    expect(configOf(store, 'fixture-conn-kerberos', 'auth_config')).toEqual({
      method: 'kerberos',
      username: 'fixture-principal@EXAMPLE.INVALID',
      kerberosServiceName: 'mongodb',
      kerberosCredentialCache: '/fixtures/krb5cc_fixture'
    });
  },
  'connection with an LDAP username and password': (store) => {
    expect(configOf(store, 'fixture-conn-ldap', 'auth_config')).toEqual({
      method: 'ldap',
      username: 'fixture-ldap-user',
      ldapUsername: 'fixture-ldap-user@example.invalid',
      password: SEALED_OR_PLAIN,
      savePassword: true
    });
  },
  'Atlas API key on a connection': (store) => {
    expect(configOf(store, 'fixture-conn-atlas', 'atlas_config')).toEqual({
      authType: 'api-key',
      projectId: 'fixture0000000000000000a1',
      publicKey: 'fixtureatlaspub',
      privateKey: SEALED_OR_PLAIN,
      clusterName: 'Cluster0'
    });
  },
  'Atlas service account on a connection': (store) => {
    expect(configOf(store, 'fixture-conn-atlas-sa', 'atlas_config')).toEqual({
      authType: 'service-account',
      projectId: 'fixture0000000000000000a2',
      clientId: 'mdb_sa_id_fixture0001',
      clientSecret: SEALED_OR_PLAIN,
      secretExpiresAt: '2027-01-02T00:00:00.000Z',
      clusterName: 'Cluster1'
    });
  },
  'catalog cache: database, collections, indexes and size stats': (store) => {
    const database = rowOf(store, `SELECT * FROM databases WHERE connection_id = '${SCRAM}'`);
    expect(database['name']).toBe('shop');
    expect(jsonOf(database['stats']).dataSize).toBe(2048);
    const collections = store
      .query('SELECT name, stats, validation FROM collections WHERE database_id = ? ORDER BY name')
      .all(database['id']) as Record<string, any>[];
    expect(collections.map((c) => c['name'])).toEqual(['customers', 'orders']);
    expect(jsonOf(collections[0]?.['validation']).level).toBe('moderate');
    expect(jsonOf(collections[1]?.['stats']).documentCount).toBe(2);
    const indexes = store
      .query(
        "SELECT i.name FROM indexes i JOIN collections c ON c.id = i.collection_id WHERE c.name = 'orders' ORDER BY i.name"
      )
      .values();
    expect(indexes.flat()).toEqual(['_id_', 'status_1_total_-1']);
    const accessed = rowOf(store, "SELECT stats FROM indexes WHERE name = 'status_1_total_-1'");
    expect(jsonOf(accessed['stats']).accessSince).toBe('2026-01-02T03:04:05.000Z');
  },
  'collection schema in the catalog cache': (store) => {
    const row = rowOf(store, "SELECT schema FROM collections WHERE name = 'orders'");
    const stored = jsonOf(row['schema']);
    expect(stored.fields.map((f: { name: string }) => f.name)).toEqual([
      '_id',
      'status',
      'total',
      'customerId'
    ]);
    expect(stored.sampleSize).toBe(50);
  },
  'schema curation of a collection': (store) => {
    const row = rowOf(store, 'SELECT * FROM schema_curation');
    expect(row['id']).toBe(JSON.stringify([SCRAM, 'shop', 'orders']));
    expect(jsonOf(row['curation']).fields[0]).toEqual({
      path: ['status'],
      mode: 'always',
      edits: [{ value: 'refunded', kind: 'add', at: '2026-01-02T03:04:05.000Z' }]
    });
  },
  'Database Map relationship': (store) => {
    const row = rowOf(store, 'SELECT * FROM database_map_relationships');
    expect([row['connection_id'], row['source_path'], row['target_collection']]).toEqual([
      SCRAM,
      'customerId',
      'customers'
    ]);
    expect([row['verdict'], row['origin']]).toEqual(['confirmed', 'user']);
  },
  'Database Map scan': (store) => {
    const row = rowOf(store, 'SELECT * FROM database_map_scans');
    expect([row['connection_id'], row['status']]).toEqual([SCRAM, 'finished']);
    expect(jsonOf(row['checkpoint'])).toEqual({ done: ['customers', 'orders'] });
  },
  'markdown favorite': (store) => {
    const row = rowOf(store, "SELECT * FROM favorite_queries WHERE id = 'fixture-fav-notes'");
    expect([row['type'], row['code'], row['connection_id']]).toEqual(['markdown', NOTES, null]);
  },
  'second panel in a split layout': (store) => {
    const panels = (store.query('SELECT id FROM panels').values() as string[][]).flat();
    expect(panels).toHaveLength(2);
    const layout = jsonOf(rowOf(store, 'SELECT layout FROM workspace')['layout']);
    expect(layout.type).toBe('split');
    expect(layout.children.map((c: { panelId: string }) => c.panelId).sort()).toEqual(
      panels.sort()
    );
  },
  'query tab with a stored result, linked to a favorite': (store) => {
    const tab = tabOf(store, 'fixture-tab-paid');
    expect(tab['favorite_id']).toBe('fixture-fav-orders');
    expect(tab['panel_id']).not.toBeNull();
    const result = rowOf(store, "SELECT result FROM tab_results WHERE tab_id = 'fixture-tab-paid'");
    // A v1 sidecar stores a result as Relaxed EJSON: an ObjectId is `{$oid}`.
    expect(jsonOf(result['result']).value.map((d: { _id: unknown }) => d._id)).toEqual([
      { $oid: '65f000000000000000000001' },
      { $oid: '65f000000000000000000002' }
    ]);
  },
  'markdown tab opened from a favorite': (store) => {
    const tab = tabOf(store, 'fixture-tab-notes');
    expect([tab['type'], tab['favorite_id'], tab.data.content]).toEqual([
      'markdown',
      'fixture-fav-notes',
      NOTES
    ]);
  },
  'JSON viewer tab': (store) => {
    const tab = tabOf(store, 'fixture-tab-json');
    expect([tab['type'], tab.data.language]).toEqual(['json-viewer', 'json']);
  },
  'cluster monitor tab': (store) => {
    const tab = tabOf(store, 'fixture-tab-monitor');
    expect([tab['type'], tab.data.connectionId, tab.data.pollIntervalMs]).toEqual([
      'cluster-monitor',
      SCRAM,
      5000
    ]);
  },
  'user management tab': (store) => {
    const tab = tabOf(store, 'fixture-tab-users');
    expect([tab['type'], tab.data.connectionId]).toEqual(['user-management', SCRAM]);
  },
  'Database Map tab': (store) => {
    const tab = tabOf(store, 'fixture-tab-map');
    expect([tab['type'], tab.data.dbName, tab.data.selectedCollection]).toEqual([
      'database-map',
      'shop',
      'orders'
    ]);
  },
  'closed tab': (store) => {
    const tab = tabOf(store, 'fixture-tab-closed');
    expect(tab['closed_at']).not.toBeNull();
    expect(tab['panel_id']).toBeNull();
  },
  'tab in a detached window': (store) => {
    const row = rowOf(
      store,
      "SELECT * FROM detached_windows WHERE tab_id = 'fixture-tab-detached'"
    );
    expect(jsonOf(row['bounds'])).toEqual({ x: 140, y: 90, width: 960, height: 640 });
    expect(tabOf(store, 'fixture-tab-detached')['panel_id']).toBeNull();
  },
  'active tab of each panel': (store) => {
    const panels = store.query('SELECT id, active_tab_id FROM panels ORDER BY id').all();
    const main = rowOf(store, 'SELECT active_panel_id FROM workspace')['active_panel_id'];
    expect(panels).toContainEqual({ id: 'fixture-panel-side', active_tab_id: 'fixture-tab-json' });
    expect(panels).toContainEqual({ id: main, active_tab_id: 'fixture-tab-paid' });
  },
  'sidebar folders with nodes': (store) => {
    const nodes = store
      .query(
        'SELECT n.section, n.node_type, n.name, n.item_id, p.name AS parent FROM sidebar_tree_nodes n LEFT JOIN sidebar_tree_nodes p ON p.id = n.parent_id ORDER BY n.section, n.node_type, n.name, n.item_id'
      )
      .all();
    expect(nodes).toEqual([
      {
        section: 'connections',
        node_type: 'connection',
        name: null,
        item_id: SCRAM,
        parent: 'Servers'
      },
      { section: 'connections', node_type: 'folder', name: 'Servers', item_id: null, parent: null },
      {
        section: 'favorites',
        node_type: 'favorite_query',
        name: null,
        item_id: 'fixture-fav-notes',
        parent: 'Reports'
      },
      {
        section: 'favorites',
        node_type: 'favorite_query',
        name: null,
        item_id: 'fixture-fav-orders',
        parent: 'Reports'
      },
      {
        section: 'favorites',
        node_type: 'folder',
        name: 'Archive',
        item_id: null,
        parent: 'Reports'
      },
      { section: 'favorites', node_type: 'folder', name: 'Reports', item_id: null, parent: null },
      {
        section: 'pinned',
        node_type: 'pinned_collection',
        name: null,
        item_id: 'fixture-pin-orders',
        parent: null
      }
    ]);
  },
  snippets: (store) => {
    expect(store.query('SELECT id, is_default_query FROM snippets ORDER BY id').all()).toEqual([
      { id: 'fixture-snippet-default', is_default_query: 1 },
      { id: 'fixture-snippet-recent', is_default_query: 0 }
    ]);
  },
  'custom theme, set as the active theme': (store) => {
    const theme = rowOf(store, "SELECT * FROM themes WHERE id = 'fixture-theme-dusk'");
    expect(jsonOf(theme['config']).colors.primary).toBe('#4f8cff');
    expect(rowOf(store, 'SELECT active_theme_id FROM ui_state')['active_theme_id']).toBe(
      'fixture-theme-dusk'
    );
  },
  'kv: last seen version': (store, tag) => {
    const row = rowOf(store, "SELECT value FROM kv WHERE key = 'lastSeenVersion'");
    expect(row['value']).toBe(tag.slice(1));
  },
  'kv: hidden Database Map findings': (store) => {
    const key = `databaseMap.hiddenFindings:${SCRAM}:shop`;
    const row = rowOf(store, `SELECT value FROM kv WHERE key = '${key}'`);
    expect(jsonOf(row['value'])).toEqual(['no-index:orders:customerId']);
  },
  'expanded tree items': (store) => {
    const row = rowOf(store, 'SELECT expanded_tree_items FROM ui_state');
    // `encodeTreeId` joins the parts with the record separator \x1E (`utils/treeIds.ts`).
    expect(jsonOf(row['expanded_tree_items'])).toEqual([
      `connection:${SCRAM}`,
      `db:${SCRAM}\x1Eshop`
    ]);
  },
  'keybinding overrides': (store) => {
    const row = rowOf(store, 'SELECT keybinding_overrides FROM ui_state');
    expect(jsonOf(row['keybinding_overrides'])).toEqual({
      'tab.close': ['mod+KeyQ'],
      'sidebar.focusSearch': null
    });
  },
  'feature visibility': (store) => {
    const row = rowOf(store, 'SELECT feature_visibility FROM ui_state');
    expect(jsonOf(row['feature_visibility'])).toEqual({
      'footer.hotkeys': false,
      'sidebar.pinned': false
    });
  },
  'MCP settings with a token': (store) => {
    const row = rowOf(store, 'SELECT enabled, token, port FROM mcp_settings');
    expect(row).toEqual({ enabled: 1, token: SEALED_OR_PLAIN, port: 27321 });
  },
  'MCP scope': (store) => {
    expect(jsonOf(rowOf(store, 'SELECT scope FROM mcp_settings')['scope'])).toEqual({
      mode: 'selected',
      connections: [{ connectionId: SCRAM, databases: ['shop'] }]
    });
  },
  'MCP tool policy, blocked categories and tools': (store) => {
    const row = rowOf(store, 'SELECT * FROM mcp_settings');
    expect(jsonOf(row['tool_policy'])).toEqual({
      workspace: 'allow',
      appDelete: 'ask',
      database: 'ask',
      toolOverrides: { clear_operation_logs: 'allow' }
    });
    expect(row['activity_args_mode']).toBe('full');
    expect(jsonOf(row['blocked_categories'])).toEqual(['clone-data']);
    expect(jsonOf(row['blocked_tools'])).toEqual(['delete_connection']);
  },
  'MCP skip query tabs': (store) => {
    expect(rowOf(store, 'SELECT skip_query_tabs FROM mcp_settings')['skip_query_tabs']).toBe(1);
  },
  'MCP activity row': (store) => {
    const row = rowOf(store, 'SELECT * FROM mcp_activity');
    expect([row['tool_name'], row['connection_id'], row['tab_id']]).toEqual([
      'execute_query',
      SCRAM,
      'fixture-tab-paid'
    ]);
  },
  'license row with a signed key': (store) => {
    const row = rowOf(store, 'SELECT * FROM license');
    expect([row['tier'], row['plan_type'], row['subscription_id']]).toEqual([
      'pro',
      'lifetime',
      '4242'
    ]);
    expect([row['license_key'], row['customer_email'], row['signature']]).toEqual([
      SEALED_OR_PLAIN,
      SEALED_OR_PLAIN,
      SEALED_OR_PLAIN
    ]);
  }
};

/** The states a seeded store can launch in: its own, and the keychain arriving for the first time. */
const statesOf = (entry: ManifestEntry): ('legacy' | 'keychain')[] =>
  entry.secrets === 'keychain' ? ['keychain'] : ['legacy', 'keychain'];

/** How a secret reads in the file: as plain text, in the legacy envelope or the root-key one. */
function formatOf(value: string): 'plain' | 'legacy' | 'keychain' {
  if (value.startsWith('$ENC$v2.')) return 'keychain';
  return value.startsWith('$ENC$') ? 'legacy' : 'plain';
}

describe('the fixture gaps opened by 1.14.1', () => {
  for (const entry of SEEDED_STORES) {
    const seeded = entry.seeded ?? [];
    const absent = entry.absent ?? [];

    it(`${entry.file}: each new seeded kind reads back after a 1.14.1 launch`, async () => {
      // Every step has a read-back, and every read-back has a step or a reason it is absent.
      const unchecked = seeded.filter(
        (step) => !READ_BACK[step] && !EARLIER_STEPS.includes(step) && !step.startsWith('secrets')
      );
      expect(unchecked).toEqual([]);
      const absentSteps = absent.map((line) => line.slice(0, line.lastIndexOf(': arrived in ')));
      expect(
        Object.keys(READ_BACK)
          .filter((step) => !seeded.includes(step))
          .sort()
      ).toEqual(absentSteps.sort());
      // An absent step names a feature that arrived after this release.
      for (const line of absent) {
        const arrived = line.slice(line.lastIndexOf(' ') + 1);
        expect(Bun.semver.order(entry.tag.slice(1), arrived.slice(1))).toBe(-1);
      }

      const store = launch(load(entry.file));
      for (const step of seeded) await READ_BACK[step]?.(store, entry.tag);
      expect(store.query('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    it(`${entry.file}: the MCP token reads back, and the sealed secrets follow the state, in the keychain and legacy states`, async () => {
      const before = load(entry.file);
      const stored = rowOf(before, 'SELECT license_key, customer_email FROM license');
      const token = String(rowOf(before, 'SELECT token FROM mcp_settings')['token']);
      // Plain text before 1.12.0, sealed after.
      const expected = Bun.semver.order(entry.tag.slice(1), '1.12.0') < 0 ? 'plain' : entry.secrets;
      expect(
        [stored['license_key'], stored['customer_email'], token].map((v): string =>
          formatOf(String(v))
        )
      ).toEqual([expected, expected, expected]);

      for (const state of statesOf(entry)) {
        const store = load(entry.file);
        const secrets = await launchWithSweep(store, state);
        const mcp = await new MCPSettingsRepository(drizzle(store, { schema }), secrets).get();
        expect([mcp.token, mcp.tokenUnreadable]).toEqual([MCP_TOKEN, undefined]);
        // After the sweep the file holds the envelope of the state.
        const after = rowOf(store, 'SELECT license_key FROM license')['license_key'];
        expect(formatOf(String(after))).toBe(state);
      }
    });

    it(`${entry.file}: X.509, Kerberos, LDAP and Atlas secrets read back in the keychain state`, async () => {
      const store = load(entry.file);
      const secrets = await launchWithSweep(store, 'keychain');
      const all = await repository(store, secrets).getAll();
      const byId = (id: string) => {
        const found = all.find((c) => c.id === id);
        if (!found) throw new Error(`${id} did not read back`);
        return found;
      };
      const x509 = byId('fixture-conn-x509');
      expect([x509.x509CertificatePath, x509.x509CertificatePassphrase]).toEqual([
        '/fixtures/certs/client.pem',
        'fixture-x509-passphrase'
      ]);
      // Kerberos holds no secret in v1: the ticket comes from the system.
      const kerberos = byId('fixture-conn-kerberos');
      expect([
        kerberos.username,
        kerberos.kerberosServiceName,
        kerberos.kerberosCredentialCache,
        kerberos.password
      ]).toEqual([
        'fixture-principal@EXAMPLE.INVALID',
        'mongodb',
        '/fixtures/krb5cc_fixture',
        undefined
      ]);
      const ldap = byId('fixture-conn-ldap');
      expect([ldap.ldapUsername, ldap.password]).toEqual([
        'fixture-ldap-user@example.invalid',
        'fixture-ldap-password'
      ]);
      const sealed = [
        configOf(store, 'fixture-conn-x509', 'auth_config').x509CertificatePassphrase,
        configOf(store, 'fixture-conn-ldap', 'auth_config').password
      ];

      const atlas = await repository(store, secrets).getAtlasConfig('fixture-conn-atlas');
      const account = await repository(store, secrets).getAtlasConfig('fixture-conn-atlas-sa');
      if (seeded.includes('Atlas API key on a connection')) {
        expect(atlas).toEqual({
          authType: 'api-key',
          publicKey: 'fixtureatlaspub',
          privateKey: 'fixture-atlas-private-key',
          projectId: 'fixture0000000000000000a1',
          clusterName: 'Cluster0'
        });
        sealed.push(configOf(store, 'fixture-conn-atlas', 'atlas_config').privateKey);
      } else {
        expect(atlas).toBeUndefined();
      }
      if (seeded.includes('Atlas service account on a connection')) {
        expect(account).toEqual({
          authType: 'service-account',
          clientId: 'mdb_sa_id_fixture0001',
          clientSecret: 'fixture-atlas-client-secret',
          projectId: 'fixture0000000000000000a2',
          clusterName: 'Cluster1',
          secretExpiresAt: '2027-01-02T00:00:00.000Z'
        });
        sealed.push(configOf(store, 'fixture-conn-atlas-sa', 'atlas_config').clientSecret);
      } else {
        expect(account).toBeUndefined();
      }
      // The sweep left every one of these secrets in the root-key envelope.
      expect(sealed.map((value) => formatOf(String(value)))).toEqual(sealed.map(() => 'keychain'));
    });
  }
});

describe('the keychain store in the two states that cannot read it', () => {
  const states = [
    ['degraded (no key arrived)', (id: string) => testSecretsProvider('degraded', id)],
    ['mismatch (another key arrived)', arrivingWrongKey]
  ] as const;

  for (const [state, provider] of states) {
    it(`${state}: secrets read empty, and an unrelated edit keeps every envelope`, async () => {
      const store = launch(load('seeded/v1.14.1-keychain.sql'));
      const secrets = provider(deviceIdOf(store));
      const before = sealedSecrets(store);
      const read = await secretsOf(store, secrets);
      expect([read.password, read.sshPassword, read.awsSecret, read.awsToken]).toEqual([
        '',
        '',
        '',
        ''
      ]);
      const scram = (await repository(store, secrets).getAll()).find(
        (c) => c.id === 'fixture-conn-scram'
      );
      if (!scram) throw new Error('fixture-conn-scram is missing');
      await repository(store, secrets).update({ ...scram, name: 'Renamed in this state' });
      expect(sealedSecrets(store)).toEqual(before);
      expect(
        store.query("SELECT name FROM connections WHERE id = 'fixture-conn-scram'").values()[0]?.[0]
      ).toBe('Renamed in this state');
    });
  }
});

describe('a consistent backup restores with the same key', () => {
  for (const { name, state } of [
    { name: 'v1.14.1-keychain', state: 'keychain' },
    { name: 'v1.11.0-legacy', state: 'legacy' }
  ] as const) {
    it(`${name}: a VACUUM INTO copy of the live WAL store, restored and relaunched, reads back`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'v1-backup-'));
      const open: Database[] = [];
      try {
        const live = new Database(join(dir, 'monghoul.db'));
        open.push(live);
        live.exec('PRAGMA journal_mode = WAL');
        load(`seeded/${name}.sql`, live);
        const secrets = await launchWithSweep(live, state);
        const backupPath = join(dir, 'monghoul.backup.db');
        live.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
        const liveSealed = sealedSecrets(live);

        // The restore: the backup file becomes the store, and the app launches on it again.
        mkdirSync(join(dir, 'restored'));
        const restoredPath = join(dir, 'restored', 'monghoul.db');
        copyFileSync(backupPath, restoredPath);
        const restored = new Database(restoredPath);
        open.push(restored);
        launch(restored);
        expect(deviceIdOf(restored)).toBe(TEST_DEVICE_ID);
        expect(sealedSecrets(restored)).toEqual(liveSealed);
        expect(await secretsOf(restored, secrets)).toEqual(READABLE);
      } finally {
        for (const db of open) db.close(false);
        // Best effort: on Windows a file a finalizer has not released yet cannot be removed, and
        // a temporary directory left behind is not a failed check.
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {}
      }
    });
  }
});

const REPOSITORY = REPO_ROOT;

/** A git object such as `v1.14.1:src/shared/tabTypes.ts` as text, or null when there is none. */
function gitShow(object: string): string | null {
  try {
    const result = Bun.spawnSync(['git', '-C', REPOSITORY, 'show', object], {
      stdout: 'pipe',
      stderr: 'pipe'
    });
    return result.exitCode === 0 ? result.stdout.toString() : null;
  } catch {
    return null;
  }
}

const hasTag = gitShow(`${V1_LAUNCH_TAG}:${V1_LAUNCH_SOURCES[0].path}`) !== null;

const DECLARATION = /^(?:export )?(?:async )?(?:function|const|interface|type|class) (\w+)/;
const BLOCK = /^(?:export )?(?:async )?(?:function|interface|class) /;

function countOf(line: string, characters: string): number {
  let count = 0;
  for (const character of line) if (characters.includes(character)) count += 1;
  return count;
}

/**
 * Each top-level declaration of a source file, with the doc comment right above it, by name.
 *
 * A function, interface or class ends at the first `}` in column 0. A `const` or `type` ends at
 * the first line that ends with `;` outside a template literal and outside brackets.
 */
function declarations(text: string): Map<string, string> {
  const lines = text.split('\n');
  const out = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    const name = DECLARATION.exec(lines[i] ?? '')?.[1];
    if (!name) continue;
    let first = i;
    if ((lines[i - 1] ?? '').trim().endsWith('*/')) {
      let j = i - 1;
      while (j >= 0 && !(lines[j] ?? '').trim().startsWith('/**')) j -= 1;
      if (j >= 0) first = j;
    }
    let last = i;
    if (BLOCK.test(lines[i] ?? '')) {
      while (last < lines.length && lines[last] !== '}') last += 1;
    } else {
      let ticks = 0;
      let depth = 0;
      for (; last < lines.length; last++) {
        const line = lines[last] ?? '';
        ticks += countOf(line, '`');
        depth += countOf(line, '([{') - countOf(line, ')]}');
        if (ticks % 2 === 0 && depth === 0 && line.trimEnd().endsWith(';')) break;
      }
    }
    out.set(name, lines.slice(first, last + 1).join('\n'));
    i = last;
  }
  return out;
}

/** Every CREATE statement a store holds, as the store holds it. */
const createText = (sqlite: Database) =>
  sqlite
    .query(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
    )
    .all();

describe('the frozen 1.14.1 launch', () => {
  const skipped = hasTag
    ? ''
    : ` (skipped: tag ${V1_LAUNCH_TAG} is not in this clone, and CI clones without tags)`;

  it.skipIf(!hasTag)(`the frozen 1.14.1 launch matches tag v1.14.1 byte for byte${skipped}`, () => {
    const helper = readFileSync(join(REPO_ROOT, 'tests/helpers/v1Launch.ts'), 'utf8');
    const frozen = declarations(helper);
    const copied: string[] = [];
    for (const source of V1_LAUNCH_SOURCES) {
      const text = gitShow(`${V1_LAUNCH_TAG}:${source.path}`) ?? '';
      expect({
        path: source.path,
        sha256: createHash('sha256').update(text).digest('hex')
      }).toEqual({ path: source.path, sha256: source.sha256 });
      const tagged = declarations(text);
      for (const name of source.declarations) {
        expect({ name, text: frozen.get(name) }).toEqual({ name, text: tagged.get(name) });
        copied.push(name);
      }
    }
    // The helper declares nothing else, so no code of its own can change what the launch does.
    expect([...frozen.keys()].sort()).toEqual(
      [...copied, 'V1_LAUNCH_SOURCES', 'V1_LAUNCH_TAG'].sort()
    );
    // And it holds nothing else: with the declarations, the two known imports and the comments
    // taken out, only white space is left. A top-level statement or another import could change
    // what the launch does.
    let rest = helper;
    for (const text of frozen.values()) rest = rest.replace(text, '');
    for (const line of [
      "import type { Database } from 'bun:sqlite';",
      "import { logger } from '@sidecar/platform/logger';"
    ]) {
      rest = rest.replace(`${line}\n`, '');
    }
    const statements = rest
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    expect(statements).toEqual([]);
  });

  it('a fresh store from the frozen launch has the CREATE text of the 1.14.1 format', () => {
    const format = formats.find((f) => f.members?.includes(V1_LAUNCH_TAG));
    if (!format) throw new Error(`no format fixture lists ${V1_LAUNCH_TAG}`);
    expect(createText(launch(new Database(':memory:')))).toEqual(createText(load(format.file)));
  });
});

/**
 * Child process of `scripts/v1-store-fixtures.ts`: builds one v1 store with the code of one v1
 * release and writes it as SQL text.
 *
 * Usage: `MONGHOUL_DATA_DIR=<empty dir> bun scripts/lib/v1StoreChild.ts <tagDir> <tag> <mode> <out.sql> <report.json>`
 *
 * `<tagDir>` holds `git archive <tag> src/main src/shared` plus a `tsconfig.json` that maps the
 * `@shared` and `@main` aliases to that tree, so every import resolves to the release's own code.
 * Only the npm packages come from this repository's `node_modules`.
 *
 * Modes:
 * - `fresh`: the store the release creates on first launch, with no user data.
 * - `plaintext`, `legacy`, `keychain`: the same store, then synthetic user data written through the
 *   release's own repositories. The mode names the secret format the release writes for connection
 *   fields: plaintext before 1.4.20, the device-key envelope (`legacy`) from 1.4.20, and the
 *   root-key envelope (`keychain`) from 1.12.0. In `keychain` and `legacy` the release's own
 *   secrets sweep runs after the seed, as `app.ts` runs it at boot.
 *
 * A seed step for a feature that arrived after `<tag>` does not run. `SINCE` names the first tag
 * of each such feature, and the report lists the step under `absent` with that tag. A step that
 * runs and fails goes under `skipped`, and the parent then stops.
 *
 * The device ID lives in the store (`ui_state.device_id`), as in every v1 release: the child stamps
 * the fixture's ID there first and then reads it back through the release's `ensureDeviceId`, which
 * is what `app.ts` hands the repositories. A legacy envelope is therefore readable from the store
 * file alone.
 *
 * A separate process per store, because `AppDatabase` is a process-wide singleton that reads
 * `MONGHOUL_DATA_DIR` once at import.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dumpSqliteAsSql } from './sqliteSqlDump';
import {
  FIXTURE_DEVICE_ID,
  FIXTURE_ISO,
  FIXTURE_ROOT_KEY,
  FIXTURE_TIME,
  LEGACY_SCHEMA,
  LICENSE_EMAIL,
  LICENSE_KEY,
  MCP_TOKEN,
  NOTES,
  ON_SHOP,
  QUERY_RESULT,
  SCHEMA_V2,
  SCRAM,
  SIDE_PANEL,
  SINCE
} from './v1StoreSeedData';

const [tagDir, tag, mode, outSql, outReport] = process.argv.slice(2);
if (!tagDir || !tag || !mode || !outSql || !outReport) {
  console.error(
    'usage: v1StoreChild.ts <tagDir> <tag> <fresh|plaintext|legacy|keychain> <out.sql> <report.json>'
  );
  process.exit(2);
}

function version(of: string): number[] {
  return of.replace(/^v/, '').split('.').map(Number);
}

/** True when this release is `first` or later. */
function since(first: string): boolean {
  const a = version(tag as string);
  const b = version(first);
  for (let i = 0; i < 3; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (entry.name.endsWith('.ts')) out.push(path);
  }
  return out;
}

const files = sourceFiles(join(tagDir, 'src', 'main'));

/**
 * The module of this release that exports `name`, found by its declaration. `others` are older
 * names of the same export, tried in order.
 */
async function load(name: string, ...others: string[]): Promise<any> {
  for (const candidate of [name, ...others]) {
    const declaration = new RegExp(
      `^export (class|function|async function|const) ${candidate}\\b`,
      'm'
    );
    const file = files.find((f) => declaration.test(readFileSync(f, 'utf8')));
    if (file) return (await import(file))[candidate];
  }
  throw new Error(`${name} is not in this release`);
}

const report: { mode: string; seeded: string[]; absent: string[]; skipped: string[] } = {
  mode,
  seeded: [],
  absent: [],
  skipped: []
};

async function step(label: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
    report.seeded.push(label);
  } catch (error) {
    report.skipped.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A step for a feature that arrived in `first`. An earlier release records it as absent. */
async function stepSince(first: string, label: string, run: () => Promise<unknown>): Promise<void> {
  if (since(first)) await step(label, run);
  else report.absent.push(`${label}: arrived in ${first}`);
}

const AppDatabase = await load('AppDatabase');
const app = AppDatabase.getInstance();
const db = app.getDb();
const sqlite = app.getSqlite();

if (mode !== 'fresh') {
  // Preferences, the device ID and the secrets provider.
  const UIStateRepository = await load('UIStateRepository');
  const uiState = new UIStateRepository(db);
  // The width write also creates the `ui_state` row, which the device ID needs.
  await step('sidebar width preference', () => uiState.updateSidebarWidth(321));
  await step('device ID in ui_state', async () => {
    sqlite.query('UPDATE ui_state SET device_id = ? WHERE id = 1').run(FIXTURE_DEVICE_ID);
    const stored = await uiState.ensureDeviceId();
    if (stored !== FIXTURE_DEVICE_ID) throw new Error(`ensureDeviceId returned ${stored}`);
  });
  const getDeviceId = () => uiState.ensureDeviceId();

  let secretsProvider: unknown;
  let secretsContext: unknown;
  let fingerprint: string | null = null;
  // Before 1.12.0 there is no secrets provider: the repository takes the device ID itself.
  const hasSecretsProvider = await load('createSecretsProvider').then(
    () => true,
    () => false
  );
  if (mode === 'keychain' || (mode === 'legacy' && hasSecretsProvider)) {
    const createSecretsProvider = await load('createSecretsProvider');
    const fingerprintOf = await load('fingerprintOf');
    const keyInfo =
      mode === 'keychain'
        ? {
            key: FIXTURE_ROOT_KEY,
            source: 'keychain',
            fingerprint: fingerprintOf(FIXTURE_ROOT_KEY)
          }
        : { key: null, source: 'none', fingerprint: null };
    fingerprint = keyInfo.fingerprint;
    secretsProvider = createSecretsProvider({
      getDeviceId,
      getStoredFingerprint: async () => null,
      keyInfo
    });
    secretsContext = await (secretsProvider as () => Promise<unknown>)();
  }

  const ConnectionsRepository = await load('ConnectionsRepository');
  const connections =
    mode === 'plaintext'
      ? new ConnectionsRepository(db)
      : mode === 'legacy' && !secretsProvider
        ? new ConnectionsRepository(db, getDeviceId)
        : new ConnectionsRepository(db, secretsProvider);

  await step('connection with password, URI credentials and SSH password', () =>
    connections.add({
      id: 'fixture-conn-scram',
      name: 'Fixture SCRAM',
      uri: 'mongodb://fixture-user:fixture-uri-secret@127.0.0.1:27017/?authSource=admin',
      color: '#4f8cff',
      authMethod: 'scram-sha-256',
      authSource: 'admin',
      username: 'fixture-user',
      password: 'fixture-password-a',
      savePassword: true,
      sshConfig: {
        enabled: true,
        host: 'bastion.example.invalid',
        port: 22,
        username: 'fixture-ssh',
        authMethod: 'password',
        password: 'fixture-ssh-secret'
      }
    })
  );
  await step('connection with AWS IAM keys', () =>
    connections.add({
      id: 'fixture-conn-aws',
      name: 'Fixture AWS',
      uri: 'mongodb://cluster.example.invalid:27017/',
      authMethod: 'aws-iam',
      awsAccessKeyId: 'AKIAFIXTURE0000',
      awsSecretAccessKey: 'fixture-aws-secret',
      awsSessionToken: 'fixture-aws-token'
    })
  );

  const FavoriteQueriesRepository = await load('FavoriteQueriesRepository');
  // The view settings go in through `add`, which writes each JSON one as a JSON string inside the
  // JSON column. The fixture holds that double encoding, as a real store does.
  await step('favorite query with result view settings', () =>
    new FavoriteQueriesRepository(db).add({
      id: 'fixture-fav-orders',
      name: 'Big orders',
      connectionId: 'fixture-conn-scram',
      dbName: 'shop',
      code: 'db.orders.find({ total: { $gt: 100 } })',
      viewType: 'table',
      pinnedColumns: ['status'],
      readPreference: 'secondaryPreferred',
      chartConfig: { chartType: 'bar', xAxisField: 'status', aggregation: 'count' },
      tableConfig: { sortColumn: 'total', sortDirection: 'desc' },
      treeConfig: { keyColWidth: 180 },
      pageSize: 50
    })
  );

  const PinnedCollectionsRepository = await load('PinnedCollectionsRepository');
  await step('pinned collection', () =>
    new PinnedCollectionsRepository(db).pin(
      'fixture-conn-scram',
      'shop',
      'orders',
      'fixture-pin-orders'
    )
  );

  const WorkspaceRepository = await load('WorkspaceRepository');
  await step('query tab with source', () =>
    new WorkspaceRepository(db).createTab({
      id: 'fixture-tab-orders',
      type: 'query',
      title: 'shop.orders',
      connectionId: 'fixture-conn-scram',
      dbName: 'shop',
      code: "db.orders.find({ status: 'paid' }).limit(20)"
    })
  );

  const OperationLogsRepository = await load('OperationLogsRepository');
  await step('query history row', () =>
    new OperationLogsRepository(db).create({
      operationType: 'query',
      connectionId: 'fixture-conn-scram',
      connectionName: 'Fixture SCRAM',
      dbName: 'shop',
      collectionName: 'orders',
      queryCode: "db.orders.find({ status: 'paid' })",
      durationMs: 12,
      status: 'success',
      createdAt: new Date(Date.UTC(2026, 0, 2, 3, 4, 5))
    })
  );

  // The other authentication methods and Atlas.
  await step('connection with an X.509 certificate and passphrase', () =>
    connections.add({
      id: 'fixture-conn-x509',
      name: 'Fixture X.509',
      uri: 'mongodb://x509.example.invalid:27017/?authMechanism=MONGODB-X509&tls=true',
      authMethod: 'x509',
      x509CertificatePath: '/fixtures/certs/client.pem',
      x509CertificatePassphrase: 'fixture-x509-passphrase',
      sslConfig: {
        enabled: true,
        allowInvalidCertificates: false,
        caCertificatePath: '/fixtures/certs/ca.pem'
      }
    })
  );
  // Kerberos stores no secret: the form has no password field, and the ticket comes from the
  // system (`kerberosAuthStrategy.ts`).
  await step('connection with a Kerberos principal and service name', () =>
    connections.add({
      id: 'fixture-conn-kerberos',
      name: 'Fixture Kerberos',
      uri: 'mongodb://kerberos.example.invalid:27017/?authMechanism=GSSAPI&authSource=%24external',
      authMethod: 'kerberos',
      username: 'fixture-principal@EXAMPLE.INVALID',
      kerberosServiceName: 'mongodb',
      kerberosCredentialCache: '/fixtures/krb5cc_fixture'
    })
  );
  await step('connection with an LDAP username and password', () =>
    connections.add({
      id: 'fixture-conn-ldap',
      name: 'Fixture LDAP',
      uri: 'mongodb://ldap.example.invalid:27017/?authMechanism=PLAIN&authSource=%24external',
      authMethod: 'ldap',
      username: 'fixture-ldap-user',
      ldapUsername: 'fixture-ldap-user@example.invalid',
      password: 'fixture-ldap-password',
      savePassword: true
    })
  );
  await stepSince(SINCE.atlasApiKey, 'Atlas API key on a connection', async () => {
    await connections.add({
      id: 'fixture-conn-atlas',
      name: 'Fixture Atlas',
      uri: 'mongodb+srv://cluster0.example.invalid/',
      authMethod: 'scram-sha-256',
      username: 'fixture-atlas-user',
      password: 'fixture-atlas-db-password',
      savePassword: true
    });
    await connections.setAtlasConfig('fixture-conn-atlas', {
      authType: 'api-key',
      publicKey: 'fixtureatlaspub',
      privateKey: 'fixture-atlas-private-key',
      projectId: 'fixture0000000000000000a1',
      clusterName: 'Cluster0'
    });
  });
  await stepSince(SINCE.atlasServiceAccount, 'Atlas service account on a connection', async () => {
    await connections.add({
      id: 'fixture-conn-atlas-sa',
      name: 'Fixture Atlas service account',
      uri: 'mongodb+srv://cluster1.example.invalid/',
      authMethod: 'none'
    });
    await connections.setAtlasConfig('fixture-conn-atlas-sa', {
      authType: 'service-account',
      clientId: 'mdb_sa_id_fixture0001',
      clientSecret: 'fixture-atlas-client-secret',
      projectId: 'fixture0000000000000000a2',
      clusterName: 'Cluster1',
      secretExpiresAt: '2027-01-02T00:00:00.000Z'
    });
  });

  // The catalog cache, stored schemas, schema curation and the Database Map.
  await step('catalog cache: database, collections, indexes and size stats', async () => {
    await connections.syncDatabases(SCRAM, [{ name: 'shop' }]);
    await connections.updateDbSizeStats(SCRAM, 'shop', {
      dataSize: 2048,
      storageSize: 8192,
      indexSize: 4096
    });
    await connections.syncCollections(SCRAM, 'shop', [
      { name: 'orders', type: 'collection' },
      {
        name: 'customers',
        type: 'collection',
        hasValidator: true,
        validationLevel: 'moderate',
        validationAction: 'warn'
      }
    ]);
    await connections.updateCollectionSizeStats(SCRAM, 'shop', 'orders', {
      dataSize: 1024,
      storageSize: 4096,
      documentCount: 2,
      avgDocumentSize: 512,
      indexCount: 2,
      totalIndexSize: 4096
    });
    await connections.syncIndexes(SCRAM, 'shop', 'orders', [
      { name: '_id_', key: { _id: 1 }, size: 2048 },
      {
        name: 'status_1_total_-1',
        key: { status: 1, total: -1 },
        size: 2048,
        accessOps: 3,
        accessSince: FIXTURE_ISO
      }
    ]);
  });
  await step('collection schema in the catalog cache', async () => {
    // Before 1.14.0 the sample size is a separate argument. From 1.14.0 it is in the schema, and
    // the method answers false when the collection is not in the cache.
    if (connections.updateCollectionSchema.length >= 5) {
      await connections.updateCollectionSchema(SCRAM, 'shop', 'orders', LEGACY_SCHEMA, 50);
    } else if (
      (await connections.updateCollectionSchema(SCRAM, 'shop', 'orders', SCHEMA_V2)) !== true
    ) {
      throw new Error('shop.orders is not in the catalog cache');
    }
  });
  await stepSince(SINCE.schemaCurationAndMap, 'schema curation of a collection', async () =>
    connections.setSchemaCuration(SCRAM, 'shop', 'orders', {
      rules: {
        enabled: true,
        maxValues: 20,
        maxRatio: 0.2,
        includeNumbers: false,
        includeArrayItems: true
      },
      fields: [
        {
          path: ['status'],
          mode: 'always',
          edits: [{ value: 'refunded', kind: 'add', at: FIXTURE_ISO }]
        },
        { path: ['total'], mode: 'never' }
      ]
    })
  );
  const databaseMap = async () => new (await load('DatabaseMapRepository'))(db);
  await stepSince(SINCE.schemaCurationAndMap, 'Database Map relationship', async () =>
    (await databaseMap()).addRelationship({
      id: 'fixture-map-orders-customer',
      connectionId: SCRAM,
      dbName: 'shop',
      source: { collection: 'orders', path: 'customerId' },
      target: { collection: 'customers', path: '_id' },
      origin: 'user',
      measured: { tier: 'likely', score: 72, evidence: null },
      verdict: 'confirmed',
      note: 'Every order names its customer.',
      now: FIXTURE_TIME
    })
  );
  await stepSince(SINCE.schemaCurationAndMap, 'Database Map scan', async () =>
    (await databaseMap()).insertScan(
      {
        id: 'fixture-map-scan-shop',
        connectionId: SCRAM,
        dbName: 'shop',
        status: 'finished',
        options: { sampleSize: 100, deadlineSeconds: 60, verify: true },
        checkpoint: { done: ['customers', 'orders'] },
        collections: {
          customers: { kind: 'collection', documents: 1, read: true, sampled: 1, status: 'done' },
          orders: { kind: 'collection', documents: 2, read: true, sampled: 2, status: 'done' }
        },
        summary: {
          progress: { collectionsDone: 2, collectionsTotal: 2 },
          budget: { valuesChecked: 2, valuesBudget: 2000, commands: 6 },
          found: { verified: 0, likely: 1 },
          gaps: [],
          elapsedMs: 840
        },
        startedAt: FIXTURE_TIME,
        finishedAt: FIXTURE_TIME + 840
      },
      FIXTURE_TIME + 840
    )
  );

  const favorites = new FavoriteQueriesRepository(db);
  // Favorites, panels, tabs, stored results and windows.
  await step('markdown favorite', () =>
    favorites.add({
      id: 'fixture-fav-notes',
      type: 'markdown',
      name: 'Shop notes',
      code: NOTES
    })
  );

  const workspace = new WorkspaceRepository(db);
  let mainPanel = '';
  await step('second panel in a split layout', async () => {
    const panels = sqlite.query('SELECT id FROM panels').all() as { id: string }[];
    if (panels.length !== 1) throw new Error(`expected one default panel, found ${panels.length}`);
    mainPanel = (panels[0] as { id: string }).id;
    await workspace.createPanel(SIDE_PANEL);
    await workspace.updateLayout({
      type: 'split',
      direction: 'horizontal',
      children: [
        { type: 'panel', panelId: mainPanel },
        { type: 'panel', panelId: SIDE_PANEL }
      ],
      sizes: [60, 40]
    });
  });
  await step('query tab with a stored result, linked to a favorite', async () => {
    await workspace.createTab({
      id: 'fixture-tab-paid',
      type: 'query',
      title: 'Paid orders',
      order: 0,
      panelId: mainPanel,
      ...ON_SHOP,
      code: "db.orders.find({ status: 'paid' })",
      result: QUERY_RESULT
    });
    await workspace.setTabFavoriteId('fixture-tab-paid', 'fixture-fav-orders');
  });
  await step('markdown tab opened from a favorite', () =>
    workspace.createTab({
      id: 'fixture-tab-notes',
      type: 'markdown',
      title: 'Shop notes',
      order: 1,
      panelId: mainPanel,
      content: NOTES,
      favoriteId: 'fixture-fav-notes'
    })
  );
  await step('JSON viewer tab', () =>
    workspace.createTab({
      id: 'fixture-tab-json',
      type: 'json-viewer',
      title: 'order.json',
      order: 0,
      panelId: SIDE_PANEL,
      content: '{ "sku": "A-100", "qty": 2 }',
      language: 'json'
    })
  );
  await step('cluster monitor tab', () =>
    workspace.createTab({
      id: 'fixture-tab-monitor',
      type: 'cluster-monitor',
      title: 'Fixture SCRAM monitor',
      order: 1,
      panelId: SIDE_PANEL,
      connectionId: SCRAM,
      pollIntervalMs: 5000
    })
  );
  await stepSince(SINCE.userManagementTab, 'user management tab', () =>
    workspace.createTab({
      id: 'fixture-tab-users',
      type: 'user-management',
      title: 'Fixture SCRAM users',
      order: 2,
      panelId: SIDE_PANEL,
      connectionId: SCRAM
    })
  );
  await stepSince(SINCE.schemaCurationAndMap, 'Database Map tab', () =>
    workspace.createTab({
      id: 'fixture-tab-map',
      type: 'database-map',
      title: 'shop map',
      order: 2,
      panelId: mainPanel,
      ...ON_SHOP,
      selectedCollection: 'orders'
    })
  );
  await step('closed tab', async () => {
    await workspace.createTab({
      id: 'fixture-tab-closed',
      type: 'query',
      title: 'Customer count',
      order: 3,
      panelId: mainPanel,
      ...ON_SHOP,
      code: 'db.customers.countDocuments()'
    });
    await workspace.softDeleteTab('fixture-tab-closed');
  });
  await step('tab in a detached window', async () => {
    await workspace.createTab({
      id: 'fixture-tab-detached',
      type: 'query',
      title: 'Pending orders',
      order: 3,
      panelId: SIDE_PANEL,
      ...ON_SHOP,
      code: "db.orders.find({ status: 'pending' })"
    });
    await workspace.detachTab('fixture-tab-detached', { x: 140, y: 90, width: 960, height: 640 });
  });
  await step('active tab of each panel', async () => {
    await workspace.updatePanelActiveTab(mainPanel, 'fixture-tab-paid');
    await workspace.updatePanelActiveTab(SIDE_PANEL, 'fixture-tab-json');
    await workspace.updateActivePanelId(mainPanel);
  });

  // The sidebar tree, snippets, themes, kv keys and preferences.
  const SidebarTreeRepository = await load('SidebarTreeRepository');
  await step('sidebar folders with nodes', async () => {
    const tree = new SidebarTreeRepository(db);
    const node = (section: string, nodeType: string, itemId: string, parentId?: string) =>
      tree.addItemNode({ section, nodeType, itemId, parentId });
    const reports = await tree.addFolder({ section: 'favorites', name: 'Reports' });
    await tree.addFolder({ section: 'favorites', name: 'Archive', parentId: reports.id });
    await node('favorites', 'favorite_query', 'fixture-fav-orders', reports.id);
    await node('favorites', 'favorite_query', 'fixture-fav-notes', reports.id);
    const servers = await tree.addFolder({ section: 'connections', name: 'Servers' });
    await node('connections', 'connection', SCRAM, servers.id);
    await node('pinned', 'pinned_collection', 'fixture-pin-orders');
  });

  const SnippetsRepository = await load('SnippetsRepository');
  await step('snippets', async () => {
    const snippets = new SnippetsRepository(db);
    await snippets.add({
      id: 'fixture-snippet-recent',
      name: 'Recent orders',
      description: 'Orders from the last day',
      code: 'db.orders.find({ createdAt: { $gt: new Date(Date.now() - 86400000) } })'
    });
    await snippets.add({
      id: 'fixture-snippet-default',
      name: 'Default query',
      description: 'The code a new query tab starts with',
      code: "db.getCollection('orders').find({}).limit(50)",
      isDefaultQuery: true
    });
  });

  const ThemesRepository = await load('ThemesRepository');
  await step('custom theme, set as the active theme', async () => {
    const themes = new ThemesRepository(db);
    await themes.create({
      id: 'fixture-theme-dusk',
      name: 'Fixture Dusk',
      config: {
        id: 'fixture-theme-dusk',
        name: 'Fixture Dusk',
        isBuiltIn: false,
        colors: { primary: '#4f8cff', background: '#14181f', foreground: '#e6e9ef' }
      },
      isBuiltIn: false
    });
    await themes.setActiveThemeId('fixture-theme-dusk');
  });

  const KVRepository = await load('KVRepository');
  const kv = new KVRepository(db);
  // The renderer's update check writes `lastSeenVersion` (`useAutoUpdater`), and the Database Map
  // writes the hidden findings under the key `hiddenKey` builds (`databaseMapModel.ts`).
  await step('kv: last seen version', async () => kv.set('lastSeenVersion', tag.slice(1)));
  await stepSince(SINCE.schemaCurationAndMap, 'kv: hidden Database Map findings', async () =>
    kv.set(
      `databaseMap.hiddenFindings:${SCRAM}:shop`,
      JSON.stringify(['no-index:orders:customerId'])
    )
  );

  await step('expanded tree items', () =>
    // The tree's ids, as the renderer's `encodeTreeId` builds them at every seeded tag: the type,
    // a colon, then the parts joined by the record separator \x1E (`utils/treeIds.ts`).
    uiState.updateExpandedTreeItems([`connection:${SCRAM}`, `db:${SCRAM}\x1Eshop`])
  );
  await stepSince(SINCE.keybindingOverrides, 'keybinding overrides', () =>
    uiState.setKeybindingOverrides({ 'tab.close': ['mod+KeyQ'], 'sidebar.focusSearch': null })
  );
  await stepSince(SINCE.featureVisibility, 'feature visibility', () =>
    uiState.setFeatureVisibility({ 'footer.hotkeys': false, 'sidebar.pinned': false })
  );

  // MCP settings and activity, and the license.
  // From 1.12.0 these two repositories take the secrets provider, and seal the token, the license
  // key and the email. Before 1.12.0 they store them as plain text.
  const MCPSettingsRepository = await load('MCPSettingsRepository', 'McpSettingsRepository');
  const mcp = secretsProvider
    ? new MCPSettingsRepository(db, secretsProvider)
    : new MCPSettingsRepository(db);
  await step('MCP settings with a token', () =>
    mcp.save({ enabled: true, token: MCP_TOKEN, reviewModeEnabled: true, port: 27321 })
  );
  await stepSince(SINCE.mcpScope, 'MCP scope', () =>
    mcp.save({
      scope: { mode: 'selected', connections: [{ connectionId: SCRAM, databases: ['shop'] }] }
    })
  );
  await stepSince(SINCE.mcpToolPolicy, 'MCP tool policy, blocked categories and tools', () =>
    mcp.save({
      toolPolicy: {
        workspace: 'allow',
        appDelete: 'ask',
        database: 'ask',
        toolOverrides: { clear_operation_logs: 'allow' }
      },
      activityArgsMode: 'full',
      blockedCategories: ['clone-data'],
      blockedTools: ['delete_connection']
    })
  );
  await stepSince(SINCE.mcpSkipQueryTabs, 'MCP skip query tabs', () =>
    mcp.save({ skipQueryTabs: true })
  );
  await stepSince(SINCE.mcpActivity, 'MCP activity row', async () => {
    const MCPActivityRepository = await load('MCPActivityRepository');
    await new MCPActivityRepository(db).create({
      type: 'tool_call',
      toolName: 'execute_query',
      sessionId: 'fixture-session-0001',
      clientName: 'Fixture Client',
      clientVersion: '1.0.0',
      riskClass: 'destructive',
      connectionId: SCRAM,
      dbName: 'shop',
      argsSummary: { code: "db.orders.find({ status: 'paid' })" },
      outcome: 'success',
      approvalDecision: 'approved',
      approvalDecidedAt: FIXTURE_TIME + 900,
      approvalLatencyMs: 900,
      durationMs: 12,
      tabId: 'fixture-tab-paid',
      createdAt: FIXTURE_TIME
    });
  });

  const LicenseRepository = await load('LicenseRepository');
  const signLicense = await load('signLicense');
  const license = secretsProvider
    ? new LicenseRepository(db, secretsProvider)
    : new LicenseRepository(db);
  // Signed by the release's own `signLicense` for the fixture device, so the release's license
  // check accepts the row. Before 1.12.2 the function takes three arguments and ignores the fourth.
  await step('license row with a signed key', () =>
    license.save({
      tier: 'pro',
      licenseKey: LICENSE_KEY,
      subscriptionId: 4242,
      accountId: 1717,
      customerEmail: LICENSE_EMAIL,
      planType: 'lifetime',
      activatedAt: FIXTURE_TIME,
      expiresAt: null,
      signature: signLicense('pro', LICENSE_KEY, FIXTURE_DEVICE_ID, {
        planType: 'lifetime',
        expiresAt: null
      }),
      downgradeReason: null
    })
  );

  if (secretsContext) {
    const migrateSecrets = await load('migrateSecrets');
    await step(`secrets sweep (${mode})`, async () =>
      migrateSecrets(sqlite, secretsContext, mode === 'keychain' ? fingerprint : null)
    );
  }
}

sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)');
writeFileSync(outSql, dumpSqliteAsSql(sqlite));
writeFileSync(outReport, `${JSON.stringify(report, null, 2)}\n`);
// The release's pino logger can throw from its exit hook once the process ends; the outputs are
// already written, and the parent checks them rather than the exit code.
process.exit(0);

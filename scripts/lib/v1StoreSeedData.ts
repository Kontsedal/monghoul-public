/**
 * The synthetic values that `v1StoreChild.ts` seeds into the v1 store fixtures, and the first v1
 * tag of each feature a seeded release may not have. Every value is invented. The fixture tests
 * (`src/sidecar/platform/storage/__tests__/v1StoreFixtures.unit.test.ts`) state the values they expect on their own, so a change
 * here shows up there.
 *
 * One of the generator files: `scripts/v1-store-fixtures.ts` hashes it into the manifest.
 */
/** The device ID the fixtures store. Equal to `TEST_DEVICE_ID` in `tests/helpers/secrets.ts`. */
export const FIXTURE_DEVICE_ID = 'test-device-0000-1111-2222';
/** The keychain root key: 32 bytes of 1, which is `testRootKey(1)` in the test helpers. */
export const FIXTURE_ROOT_KEY = Buffer.alloc(32, 1);

/**
 * The first v1 tag of each feature that a seeded release may not have. Each tag is the first one
 * where `git grep` over `src/main` finds the column, the type or the class that the step writes.
 */
export const SINCE = {
  keybindingOverrides: 'v1.6.0', // ui_state.keybinding_overrides
  featureVisibility: 'v1.7.0', // ui_state.feature_visibility
  atlasApiKey: 'v1.8.2', // connections.atlas_config
  userManagementTab: 'v1.8.2', // 'user-management' in the tabs CHECK
  mcpScope: 'v1.8.2', // mcp_settings.scope
  atlasServiceAccount: 'v1.9.0', // AtlasServiceAccountConfig
  mcpToolPolicy: 'v1.10.0', // mcp_settings.tool_policy, blocked_categories, blocked_tools
  mcpActivity: 'v1.10.0', // the mcp_activity table
  mcpSkipQueryTabs: 'v1.11.0', // mcp_settings.skip_query_tabs
  schemaCurationAndMap: 'v1.14.0' // schema_curation, database_map_*, the 'database-map' tab
} as const;

/** The connection that most seeded records point at. */
export const SCRAM = 'fixture-conn-scram';
/** A fixed time for the records whose time the caller sets: 2026-01-02 03:04:05 UTC. */
export const FIXTURE_TIME = Date.UTC(2026, 0, 2, 3, 4, 5);
export const FIXTURE_ISO = new Date(FIXTURE_TIME).toISOString();
/** The second panel, in a split beside the default one. */
export const SIDE_PANEL = 'fixture-panel-side';

export const LICENSE_KEY = 'FIXTURE-LICENSE-KEY-0001';
export const LICENSE_EMAIL = 'fixture-buyer@example.invalid';
export const MCP_TOKEN = 'fixture-mcp-token-0001';

/** What a query tab shows after it ran: the `tab_results` row. */
export const QUERY_RESULT = {
  value: [
    { _id: { $oid: '65f000000000000000000001' }, status: 'paid', total: 120 },
    { _id: { $oid: '65f000000000000000000002' }, status: 'paid', total: 340 }
  ],
  executedAt: FIXTURE_ISO,
  executionTimeMs: 9,
  collectionName: 'orders'
};

/** The analyzed schema of `shop.orders`, in the shape a release before 1.14.0 stores. */
export const LEGACY_SCHEMA = {
  fields: [
    { name: '_id', types: ['ObjectId'], count: 2 },
    { name: 'status', types: ['string'], count: 2, enumValues: ['paid', 'pending'] },
    { name: 'total', types: ['number'], count: 2 },
    { name: 'customerId', types: ['ObjectId'], count: 2 }
  ]
};

/** The same schema from the 1.14.0 analyzer: BSON type names, values per field, and metadata. */
export const SCHEMA_V2 = {
  fields: [
    { name: '_id', types: ['ObjectId'], count: 2 },
    {
      name: 'status',
      types: ['String'],
      count: 2,
      enumValues: ['paid', 'pending'],
      values: [
        { value: 'paid', type: 'String', count: 1 },
        { value: 'pending', type: 'String', count: 1 }
      ]
    },
    { name: 'total', types: ['Int32'], count: 2 },
    { name: 'customerId', types: ['ObjectId'], count: 2 }
  ],
  sampleSize: 50,
  analyzedAt: FIXTURE_ISO,
  version: 2,
  documentCount: 2,
  origin: 'modal'
};

/** The text of the markdown favorite, and of the tab opened from it. */
export const NOTES = '# Shop notes\n\nRefunds go through the support queue.';
/** The connection and database of the tabs on `shop`. */
export const ON_SHOP = { connectionId: SCRAM, dbName: 'shop' };

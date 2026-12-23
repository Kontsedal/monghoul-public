/**
 * The Database Map tab over the `.storybook/fixtures/databaseMap.ts` fixture, driven through its
 * own controls.
 */

import { ALL_TIP_KEYS } from '@renderer/features/tips/tipRegistry';
import type { Meta, StoryObj } from '@storybook/react';
import {
  CONNECTIONS,
  EVENTS_CH_SUMMARY,
  EVENTS_CLICKHOUSE,
  profileRoutesOf,
  treeNode,
  UI_STATE
} from '../../../.storybook/fixtures';
import { EVENTS_CH_ID } from '../../../.storybook/fixtures/clickhouseCatalog';
import {
  SHOP_HINTS,
  SHOP_HINTS_DEEP,
  SHOP_MAP_FAILED,
  SHOP_MAP_FIELDS_GAP,
  SHOP_MAP_FIRST_RUN,
  SHOP_MAP_FIRST_SCAN,
  SHOP_MAP_SCANNING,
  SHOP_MAP_WITH_ASSISTANT,
  SHOP_MAP_WITH_HISTORY
} from '../../../.storybook/fixtures/databaseMap';
import { CLICKHOUSE_MAP } from '../../../.storybook/fixtures/databaseMapClickhouse';
import { LARGE_MAP } from '../../../.storybook/fixtures/databaseMapLarge';
import {
  POSTGRESQL_MAP,
  POSTGRESQL_MAP_SCANNING
} from '../../../.storybook/fixtures/databaseMapPostgresql';
import { databaseMapTab, panel, workspace } from '../../../.storybook/fixtures/workspace';
import {
  DATABASE_MAP,
  DATABASE_MAP_AND_A_QUERY,
  DATABASE_MAP_EMPTY,
  ORDERS_TABLE_ON_SHOP,
  ORDERS_TREE_ON_SHOP
} from '../../../.storybook/fixtures/workspaces';
import { click, focus, rightClick, wait } from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Database Map', ...fullscreen };
export default meta;

/** The map with every field, as it opens: the last scan's summary in the inspector. */
export const Default: StoryObj = scene({ workspace: DATABASE_MAP });

/** Keys only: `_id` and the reference fields. */
export const Keys: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('input[aria-label="Keys"]')]
});

/** A verified reference, selected: its evidence line by line and the `$lookup` that follows it. */
export const Relationship: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('[aria-label="Relationship from orders.customerId"]')]
});

/** A reference found by values alone: Likely, and the sentence that says why not Verified. */
export const LikelyRelationship: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('[aria-label="Relationship from sessions.userId"]')]
});

/** A string reference to a unique code, with fewer values in the sample than verifying needs. */
export const StringReference: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('[aria-label="Relationship from orders.couponCode"]')]
});

/** A collection, selected: its size and its references both ways. */
export const Collection: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('[aria-label="Select collection orders"]')]
});

/** The orders box expanded past its nine rows. */
export const ExpandedBox: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('[data-testid="map-box-orders"] button[aria-expanded="false"]')]
});

/** Seventy-four collections fitted, each box showing its name large. */
export const LargeDatabase: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': LARGE_MAP }
});

/** A collection picked in the rail: neighbours in view, the rest dimmed. */
export const LargeDatabaseSelected: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': LARGE_MAP },
  steps: [click('aside[aria-label="Collections"] button[title="merchants"]')]
});

/** A collection picked on the map; the rail scrolls to it. */
export const LargeDatabaseSelectedOnMap: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': LARGE_MAP },
  steps: [click('[aria-label="Select collection webhook_deliveries"]')]
});

/** Mid-scan. */
export const Scanning: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': SHOP_MAP_SCANNING }
});

/** The same scan with a collection selected: the band stays, whatever the inspector shows. */
export const ScanningWithSelection: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': SHOP_MAP_SCANNING },
  steps: [click('[aria-label="Select collection orders"]')]
});

/** The first scan, before any reference is found: every collection with where it stands. */
export const FirstScan: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': SHOP_MAP_FIRST_SCAN }
});

/** Before the first scan: the settings, the limits in numbers, and Start scan. */
export const FirstRun: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': SHOP_MAP_FIRST_RUN }
});

/** The offer to scan a database opened in the tree; the step waits past the tip delay. */
export const ScanOffer: StoryObj = scene({
  world: {
    'uiState.get': {
      ...UI_STATE,
      expandedTreeItems: [treeNode.connection('conn-prod')]
    },
    'uiState.getTipsEnabled': true,
    'uiState.getDismissedTips': [...ALL_TIP_KEYS],
    'databaseMap.offer': { offer: true, connectionName: 'Production' }
  },
  steps: [click(`[data-testid="tree-toggle-${treeNode.db('conn-prod', 'shop')}"]`), wait(2600)]
});

/** A collection with more fields that could be references than the scan checks: a gap, in counts. */
export const FieldsNotChecked: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': SHOP_MAP_FIELDS_GAP }
});

/** The scan could not list the collections: the server's words, and what the map needs. */
export const ScanFailed: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': SHOP_MAP_FAILED }
});

/** Another tab over the map: React Flow's `visibility: visible` must not show through. */
export const BehindAnotherTab: StoryObj = scene({
  workspace: DATABASE_MAP_AND_A_QUERY,
  steps: [
    click('[aria-label="Select collection orders"]'),
    wait(300),
    click('[data-testid="tab-tab-orders"]'),
    wait(300)
  ]
});

/** A database with no collections. */
export const EmptyDatabase: StoryObj = scene({ workspace: DATABASE_MAP_EMPTY });

/** The Collections view: every collection's size, schema and references, largest first. */
export const Collections: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('input[aria-label="Collections"]')]
});

/** The Collections view with a collection's fields beside the table. */
export const CollectionsWithFields: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [
    click('input[aria-label="Collections"]'),
    click('[data-testid="map-collections"] main button')
  ]
});

/** The Findings view: severity once per group, each row with what it looked at and its action. */
export const Findings: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('input[aria-label^="Findings"]')]
});

/** The findings a person hid, each with Show again. */
export const HiddenFindings: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('input[aria-label^="Findings"]'), click('[data-testid="findings-hidden"]')]
});

/** A result's `customerId` peeks at the customer. */
export const FollowReference: StoryObj = scene({
  workspace: ORDERS_TABLE_ON_SHOP,
  world: { 'databaseMap.getHints': SHOP_HINTS },
  steps: [
    click('button[aria-label="Select row 1"]'),
    click('.tv-row--selected [data-column="customerId"] .tv-ref-link')
  ]
});

/** The same peek from the tree view. */
export const FollowReferenceInTree: StoryObj = scene({
  workspace: ORDERS_TREE_ON_SHOP,
  world: { 'databaseMap.getHints': SHOP_HINTS },
  steps: [
    click('[data-testid="tree-row"][data-path="doc[0].customerId"]'),
    click('.tree-row--focused .tv-ref-link')
  ]
});

/**
 * A peek inside a peek. The cell is focused, not clicked, since the link shows on `:focus-within`.
 */
export const FollowReferenceDeeper: StoryObj = scene({
  workspace: ORDERS_TABLE_ON_SHOP,
  world: { 'databaseMap.getHints': SHOP_HINTS_DEEP },
  steps: [
    focus('.tv-row[aria-rowindex="3"] [data-column="customerId"]'),
    click('.tv-row[aria-rowindex="3"] [data-column="customerId"] .tv-ref-link'),
    click('[data-peek-level="0"] [data-testid="peek-show-all"]'),
    click('[data-peek-level="0"] .tv-ref-link'),
    click('[data-peek-level="1"] button[aria-expanded="false"]')
  ]
});

/** An expanded line item's `sku` links to its product. */
export const ExpandedObjectReference: StoryObj = scene({
  workspace: ORDERS_TABLE_ON_SHOP,
  world: { 'databaseMap.getHints': SHOP_HINTS_DEEP },
  steps: [
    click('.tv-row [data-column="items"]'),
    focus('.tv-nested-row:has(.tv-ref-link) > button'),
    click('.tv-nested-row .tv-ref-link')
  ]
});

/** A sole Likely reference links unconfirmed, with Confirm and Not a Reference in its menu. */
export const ConfirmReferenceFromResult: StoryObj = scene({
  workspace: ORDERS_TABLE_ON_SHOP,
  world: { 'databaseMap.getHints': SHOP_HINTS },
  steps: [rightClick('[aria-rowindex="3"] [data-column="couponCode"]')]
});

/** A confirmed and an unconfirmed link on one row. */
export const UnconfirmedReference: StoryObj = scene({
  workspace: ORDERS_TABLE_ON_SHOP,
  world: { 'databaseMap.getHints': SHOP_HINTS },
  steps: [focus('.tv-row[aria-rowindex="3"] [data-column="couponCode"]')]
});

/** The peek of an unconfirmed link. */
export const UnconfirmedReferencePeek: StoryObj = scene({
  workspace: ORDERS_TABLE_ON_SHOP,
  world: {
    'databaseMap.getHints': SHOP_HINTS,
    'databaseMap.followReference': (input: { collection: string; value: unknown }) => ({
      document:
        input.collection === 'coupons'
          ? {
              _id: { $oid: '66b20e11e4b0a9f3d1c40e07' },
              code: input.value,
              percentOff: 10,
              validUntil: { $date: '2026-09-30T23:59:59.000Z' },
              uses: 214
            }
          : null,
      ms: 2
    })
  },
  steps: [
    focus('.tv-row[aria-rowindex="3"] [data-column="couponCode"]'),
    click('.tv-row[aria-rowindex="3"] [data-column="couponCode"] .tv-ref-link')
  ]
});

/** A database never scanned: no field links, and the menu of an id offers Add Relationship. */
export const AddRelationshipFromResult: StoryObj = scene({
  workspace: ORDERS_TABLE_ON_SHOP,
  steps: [rightClick('[aria-rowindex="2"] [data-column="customerId"]')]
});

/** The dialog it opens, with `orders` and `customerId` filled in. */
export const AddRelationshipFromResultDialog: StoryObj = scene({
  workspace: ORDERS_TABLE_ON_SHOP,
  steps: [
    rightClick('[aria-rowindex="2"] [data-column="customerId"]'),
    click('[data-testid="menu-item-add-relationship"] button')
  ]
});

/** The Export menu: the image dialog, Mermaid, the data dictionary and the references as JSON. */
export const ExportMenu: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('button[aria-label="Export"]')]
});

/** The scan settings beside Scan, open: the next scan's time limit and sample size. */
export const ScanSettings: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('[data-testid="map-scan-settings"]')]
});

/** Export image, opened from the menu: whole map, all fields, in a light theme, with a preview. */
export const ExportImage: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [click('button[aria-label="Export"]'), click('[data-testid="menu-item-image"] button')]
});

/** Export image of a long-named collection's neighbourhood. */
export const ExportImageNeighbours: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': LARGE_MAP },
  steps: [
    click('aside[aria-label="Collections"] button[title="liquidity_bridge_orders"]'),
    click('button[aria-label="Export"]'),
    click('[data-testid="menu-item-image"] button'),
    click('input[aria-label="Neighbours"]')
  ]
});

/** Export image with every field and no "more" rows. */
export const ExportImageEveryField: StoryObj = scene({
  workspace: DATABASE_MAP,
  steps: [
    click('button[aria-label="Export"]'),
    click('[data-testid="menu-item-image"] button'),
    click('[data-testid="export-map-image-modal"] input[type="checkbox"]')
  ]
});

/** A relationship an assistant added over MCP: who added it, its note, and Confirm or Remove. */
export const AssistantRelationship: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': SHOP_MAP_WITH_ASSISTANT },
  steps: [click('[aria-label="Relationship from sessions.userId"]')]
});

/** What the newest scan shows that the one a week before did not. */
export const NewlySeen: StoryObj = scene({
  workspace: DATABASE_MAP,
  world: { 'databaseMap.get': SHOP_MAP_WITH_HISTORY },
  steps: [click('input[aria-label^="Findings"]')]
});

/** A PostgreSQL database's map: the same tab, its tables by schema. */
const POSTGRESQL_MAP_TAB = workspace([
  panel('panel-main', [
    databaseMapTab({ connectionId: 'conn-analytics', dbName: 'warehouse', title: 'Map: warehouse' })
  ])
]);

/** A PostgreSQL map: the catalog's tables and their declared foreign keys, with no scan. */
export const PostgresqlMap: StoryObj = scene({
  workspace: POSTGRESQL_MAP_TAB,
  world: { 'databaseMap.get': POSTGRESQL_MAP }
});

/** A composite foreign key selected: its columns, the declaration, and the join it opens. */
export const PostgresqlMapLine: StoryObj = scene({
  workspace: POSTGRESQL_MAP_TAB,
  world: { 'databaseMap.get': POSTGRESQL_MAP },
  steps: [click('[aria-label="Relationship from sales.orders.customer_id"]')]
});

/** A table selected: its columns, its keys both ways, and Open in a SQL query. */
export const PostgresqlMapTable: StoryObj = scene({
  workspace: POSTGRESQL_MAP_TAB,
  world: { 'databaseMap.get': POSTGRESQL_MAP },
  steps: [click('[aria-label="Select collection sales.orders"]')]
});

/** The catalog's findings, each with the SQL it opens in a draft. */
export const PostgresqlMapFindings: StoryObj = scene({
  workspace: POSTGRESQL_MAP_TAB,
  world: { 'databaseMap.get': POSTGRESQL_MAP },
  steps: [click('input[aria-label^="Findings"]')]
});

/** A Likely line on a PostgreSQL map. */
export const PostgresqlMapLikely: StoryObj = scene({
  workspace: POSTGRESQL_MAP_TAB,
  world: { 'databaseMap.get': POSTGRESQL_MAP },
  steps: [click('[aria-label="Relationship from sales.events.product_id"]')]
});

/** A PostgreSQL map's Scan running: MongoDB's band, counting the lines it checks. */
export const PostgresqlMapScanning: StoryObj = scene({
  workspace: POSTGRESQL_MAP_TAB,
  world: { 'databaseMap.get': POSTGRESQL_MAP_SCANNING }
});

// ClickHouse: the same tab with Likely lines only.

const CLICKHOUSE_MAP_TAB = workspace([
  panel('panel-main', [
    databaseMapTab({
      connectionId: EVENTS_CH_ID,
      dbName: 'monghoul_ch_test',
      title: 'Map: monghoul_ch_test'
    })
  ])
]);

const CLICKHOUSE_MAP_WORLD = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    EVENTS_CH_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === EVENTS_CH_ID
      ? EVENTS_CLICKHOUSE
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
  'databaseMap.get': CLICKHOUSE_MAP
};

/** A ClickHouse map: its tables, a view and a materialized view, and two Likely lines. */
export const ClickhouseMap: StoryObj = scene({
  workspace: CLICKHOUSE_MAP_TAB,
  world: CLICKHOUSE_MAP_WORLD
});

/** A Likely line a Scan checked: every value found, still Likely, since no key is unique. */
export const ClickhouseMapLine: StoryObj = scene({
  workspace: CLICKHOUSE_MAP_TAB,
  world: CLICKHOUSE_MAP_WORLD,
  steps: [click('[aria-label="Relationship from events.user_id"]')]
});

/** ClickHouse's findings: a MergeTree table with no sorting key, a skip index on the key. */
export const ClickhouseMapFindings: StoryObj = scene({
  workspace: CLICKHOUSE_MAP_TAB,
  world: CLICKHOUSE_MAP_WORLD,
  steps: [click('input[aria-label^="Findings"]')]
});

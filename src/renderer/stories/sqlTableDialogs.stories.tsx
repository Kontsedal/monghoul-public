/**
 * The SQL table dialogs: Create Table, Add Column and a SQL table's Create Index, on
 * PostgreSQL, SQLite and ClickHouse, each opened through `openModal` as a menu row opens it. The
 * world answers the profile and the table's description, so a scene shows the read-only state and
 * the key picker's columns as the app reads them.
 */
import type { Meta, StoryObj } from '@storybook/react';
import {
  ALL_ENGINES,
  ANALYTICS_ID,
  ANALYTICS_POSTGRESQL,
  ANALYTICS_SUMMARY,
  CONNECTIONS,
  EVENTS_CH_ID,
  EVENTS_CH_SUMMARY,
  EVENTS_CLICKHOUSE,
  HITS_DESCRIPTION,
  ORDERS_DESCRIPTION,
  profileRoutesOf,
  SHOP_ORDERS_DESCRIPTION,
  SHOP_SQLITE_ID,
  SHOP_SQLITE_SUMMARY
} from '../../../.storybook/fixtures';
import { click, fill, modal, wait } from '../../../.storybook/scene';

/** A click on the statement, which closes a suggestion list as a user's click elsewhere does. */
const settle = [click('[data-testid="design-preview"]'), wait(150)];

import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Table Dialogs', ...fullscreen };
export default meta;

const routes = profileRoutesOf(CONNECTIONS);

/**
 * The three SQL profiles in the list, each answering its own view. The fixtures' profiles are
 * read-only, so a scene that writes sets the access mode it shows.
 */
function worldOf(readOnly = false) {
  const accessMode = readOnly ? ('read-only' as const) : ('read-write' as const);
  return {
    'providerProfiles.providers': ALL_ENGINES,
    ...routes,
    'providerProfiles.list': [
      ...routes['providerProfiles.list'],
      ANALYTICS_SUMMARY,
      EVENTS_CH_SUMMARY,
      SHOP_SQLITE_SUMMARY
    ],
    'providerProfiles.get': (input: { connectionId: string }) => {
      if (input.connectionId === ANALYTICS_ID) {
        return { ...ANALYTICS_POSTGRESQL, config: { ...ANALYTICS_POSTGRESQL.config, accessMode } };
      }
      if (input.connectionId === EVENTS_CH_ID) {
        return { ...EVENTS_CLICKHOUSE, config: { ...EVENTS_CLICKHOUSE.config, accessMode } };
      }
      return routes['providerProfiles.get'](input);
    },
    'providerCatalog.describe': (input: { providerId: string }) =>
      input.providerId === 'clickhouse' ? HITS_DESCRIPTION : ORDERS_DESCRIPTION,
    'providerCatalog.sqliteDescribe': SHOP_ORDERS_DESCRIPTION
  };
}

const PG = {
  connectionId: ANALYTICS_ID,
  connectionName: 'Analytics',
  target: { providerId: 'postgresql' as const, database: 'warehouse', schema: 'sales' }
};
const CH = {
  connectionId: EVENTS_CH_ID,
  connectionName: 'Events',
  target: { providerId: 'clickhouse' as const, database: 'events' }
};
const SQLITE = {
  connectionId: SHOP_SQLITE_ID,
  connectionName: 'Inventory',
  target: { providerId: 'sqlite' as const }
};

/** A new PostgreSQL table: one `id` identity key to start, the name to type. */
export const CreateTablePostgresql: StoryObj = scene({
  world: worldOf(),
  steps: [modal('sql-create-table', PG)]
});

/** Four columns, one with its settings open: a default and a reference. */
export const CreateTablePostgresqlFilled: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal('sql-create-table', PG),
    fill('[data-testid="create-table-name"]', 'shipments'),
    click('[data-testid="column-add"]'),
    fill('[data-testid="column-name-1"]', 'order_id'),
    fill('[data-testid="column-type-1"]', 'bigint'),
    click('[data-testid="column-add"]'),
    fill('[data-testid="column-name-2"]', 'status'),
    click('[data-testid="column-add"]'),
    fill('[data-testid="column-name-3"]', 'shipped_at'),
    fill('[data-testid="column-type-3"]', 'timestamptz'),
    click('[data-testid="column-row-2"] button[aria-expanded]'),
    ...settle
  ]
});

/** A type that ends the statement: the field and the row say why, and the SQL keeps its last text. */
export const CreateTablePostgresqlProblems: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal('sql-create-table', PG),
    fill('[data-testid="create-table-name"]', 'shipments'),
    fill('[data-testid="column-type-0"]', 'bigint; DROP TABLE orders'),
    ...settle
  ]
});

/** A read-only connection: Open as Draft is the one action, and the dialog says why. */
export const CreateTableReadOnly: StoryObj = scene({
  world: worldOf(true),
  steps: [modal('sql-create-table', PG), wait(150)]
});

/** SQLite: the rowid key to start; Strict and Without rowid wait under Table options. */
export const CreateTableSqlite: StoryObj = scene({
  world: worldOf(),
  steps: [modal('sql-create-table', SQLITE), fill('[data-testid="create-table-name"]', 'suppliers')]
});

/**
 * SQLite with Strict ticked: the type field's list holds only the types a STRICT table takes, so
 * the user is not offered one the table refuses.
 */
export const CreateTableSqliteStrict: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal('sql-create-table', SQLITE),
    fill('[data-testid="create-table-name"]', 'suppliers'),
    click('[data-testid="create-table-options"] summary'),
    click('[data-testid="create-table-strict"]'),
    click('[data-testid="column-type-0"]'),
    wait(150)
  ]
});

/** ClickHouse: the engine section is open, MergeTree sorted by `id`. */
export const CreateTableClickhouse: StoryObj = scene({
  world: worldOf(),
  steps: [modal('sql-create-table', CH), fill('[data-testid="create-table-name"]', 'clicks')]
});

/** Create Table Like This: the source's columns, and the note on what the copy leaves out. */
export const CreateTableLikeThis: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal('sql-create-table', {
      ...PG,
      like: {
        sourceName: 'sales.orders',
        columns: ORDERS_DESCRIPTION.columns.map((column) => ({
          name: column.name,
          type: column.type,
          nullable: column.nullable,
          defaultExpression: (column.default ?? '').startsWith('nextval(')
            ? ''
            : (column.default ?? ''),
          primaryKey: ORDERS_DESCRIPTION.primaryKey?.columns.includes(column.name) ?? false,
          unique: false,
          references: null,
          identity: column.identity ?? 'none'
        })),
        options: {},
        notCopied: 'the rows, indexes, foreign keys, checks and triggers',
        generated: []
      }
    })
  ]
});

const PG_TABLE = { ...PG, configRevision: 1, target: { ...PG.target, table: 'orders' } };

/** A NOT NULL column with no default: the note says the statement fails on a table with rows. */
export const AddColumnPostgresql: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal('sql-add-column', PG_TABLE),
    fill('[data-testid="column-name-0"]', 'carrier'),
    click('[data-testid="column-row-0"] input[type="checkbox"]'),
    wait(150)
  ]
});

/** SQLite cannot add a NOT NULL column with no default: the builder names the field. */
export const AddColumnSqliteProblem: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal('sql-add-column', {
      ...SQLITE,
      configRevision: 1,
      target: { providerId: 'sqlite' as const, table: 'orders' }
    }),
    fill('[data-testid="column-name-0"]', 'flag'),
    fill('[data-testid="column-type-0"]', 'INTEGER'),
    click('[data-testid="column-row-0"] input[type="checkbox"]'),
    ...settle
  ]
});

/**
 * Add Column on a STRICT SQLite table: the type list holds only the types the table takes, once
 * the table's facts have loaded.
 */
export const AddColumnSqliteStrict: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal('sql-add-column', {
      ...SQLITE,
      configRevision: 1,
      target: { providerId: 'sqlite' as const, table: 'orders' }
    }),
    fill('[data-testid="column-name-0"]', 'flag'),
    wait(150),
    click('[data-testid="column-type-0"]'),
    wait(150)
  ]
});

/** ClickHouse: the column's position after one of the table's columns. */
export const AddColumnClickhouse: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal('sql-add-column', {
      ...CH,
      configRevision: 1,
      target: { ...CH.target, table: 'hits' }
    }),
    fill('[data-testid="column-name-0"]', 'referrer'),
    wait(150)
  ]
});

const indexProps = (
  base: { connectionId: string; connectionName: string },
  target:
    | { providerId: 'postgresql'; database: string; schema: string; table: string }
    | { providerId: 'clickhouse'; database: string; table: string }
    | { providerId: 'sqlite'; table: string }
) => ({
  ...base,
  dbName: target.providerId === 'sqlite' ? 'main' : target.database,
  collectionName: target.table,
  sql: { target, configRevision: 1, relation: 'table' as const }
});

/** PostgreSQL: a B-tree key with Concurrently on, and a partial condition. */
export const CreateIndexPostgresql: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal(
      'create-index',
      indexProps(
        { connectionId: ANALYTICS_ID, connectionName: 'Analytics' },
        { providerId: 'postgresql', database: 'warehouse', schema: 'sales', table: 'orders' }
      )
    ),
    fill('[data-testid="create-index-field-0"]', 'customer_id'),
    fill('[data-testid="create-index-where"]', "status <> 'cancelled'"),
    ...settle
  ]
});

/** SQLite: the name follows the keys until the user types one. */
export const CreateIndexSqlite: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal(
      'create-index',
      indexProps(
        { connectionId: SHOP_SQLITE_ID, connectionName: 'Inventory' },
        { providerId: 'sqlite', table: 'orders' }
      )
    ),
    fill('[data-testid="create-index-field-0"]', 'placed_at'),
    ...settle
  ]
});

/** ClickHouse: a skip index of type set, with an expression key the row marks. */
export const CreateIndexClickhouse: StoryObj = scene({
  world: worldOf(),
  steps: [
    modal(
      'create-index',
      indexProps(
        { connectionId: EVENTS_CH_ID, connectionName: 'Events' },
        { providerId: 'clickhouse', database: 'events', table: 'hits' }
      )
    ),
    fill('[data-testid="create-index-field-0"]', 'lower(url)'),
    fill('[data-testid="create-index-name"]', 'url_idx'),
    ...settle
  ]
});

/**
 * The PostgreSQL sidebar's groups and row IDs. A schema lists each kind on its own: its relations
 * (tables, views, materialized views, foreign tables, in that order) are direct children; the other
 * kinds (sequences, functions, procedures, types) show under one `Other objects` row only when the
 * tree shows all object types. A group's ID is `nav:` plus the SHA-256 of the UTF-8 JSON
 * `[providerId, connectionId, parentLocatorKey, groupId]`, stable and naming no locator (`Other
 * objects` is `other`). Database, schema and object rows use their catalog item's `pr:` ID.
 */
import { sha256Hex } from '../../sha256';
import type { PostgresqlCatalogItem } from './postgresqlCatalog';
import {
  locatorKeyText,
  type PostgresqlLocator,
  type PostgresqlSchemaObjectKind
} from './postgresqlLocator';

export interface PostgresqlNavigationGroup {
  id: string;
  label: string;
  /** The kinds the group's listing asks for, sorted as the request needs them. */
  kinds: PostgresqlSchemaObjectKind[];
  /** The noun in the group's empty line: `No tables`. */
  noun: string;
}

/** A schema's relations, in this order: each kind is its own listing. */
export const POSTGRESQL_RELATION_GROUPS: readonly PostgresqlNavigationGroup[] = [
  { id: 'tables', label: 'Tables', kinds: ['table'], noun: 'tables' },
  { id: 'views', label: 'Views', kinds: ['view'], noun: 'views' },
  {
    id: 'materialized-views',
    label: 'Materialized views',
    kinds: ['materialized-view'],
    noun: 'materialized views'
  },
  {
    id: 'foreign-tables',
    label: 'Foreign tables',
    kinds: ['foreign-table'],
    noun: 'foreign tables'
  }
];

/** A schema's other kinds, in this order, under the `Other objects` row. */
export const POSTGRESQL_OTHER_GROUPS: readonly PostgresqlNavigationGroup[] = [
  { id: 'sequences', label: 'Sequences', kinds: ['sequence'], noun: 'sequences' },
  { id: 'functions', label: 'Functions', kinds: ['function'], noun: 'functions' },
  { id: 'procedures', label: 'Procedures', kinds: ['procedure'], noun: 'procedures' },
  { id: 'types', label: 'Types', kinds: ['type'], noun: 'types' }
];

/** The row that holds the other kinds when the options show them. */
export const POSTGRESQL_OTHER_ROW = { id: 'other', label: 'Other objects' } as const;

/** Every kind group of a schema: the relations, then the other kinds. */
export const POSTGRESQL_NAVIGATION_GROUPS: readonly PostgresqlNavigationGroup[] = [
  ...POSTGRESQL_RELATION_GROUPS,
  ...POSTGRESQL_OTHER_GROUPS
];

/** A system schema, which the catalog lists only with `showSystem`: `information_schema`, `pg_`. */
export function isPostgresqlSystemSchema(name: string): boolean {
  return name === 'information_schema' || name.startsWith('pg_');
}

/** A kind of the relations list, which every tree shows. */
export function isPostgresqlRelationKind(kind: PostgresqlLocator['kind']): boolean {
  return POSTGRESQL_RELATION_GROUPS.some((group) =>
    (group.kinds as readonly string[]).includes(kind)
  );
}

/** The locator key, as the sidecar's `locatorKey` computes it. */
export function postgresqlLocatorKey(locator: PostgresqlLocator): string {
  return sha256Hex(locatorKeyText(locator));
}

/** A group row's ID under the schema `schema` of the connection. */
export function navigationGroupId(
  connectionId: string,
  schema: Extract<PostgresqlLocator, { kind: 'schema' }>,
  groupId: string
): string {
  const parentKey = postgresqlLocatorKey(schema);
  return `nav:${sha256Hex(JSON.stringify(['postgresql', connectionId, parentKey, groupId]))}`;
}

/** A database, schema or object row's ID: `pr:` and the hash of the profile and the key. */
export function postgresqlResourceRowId(connectionId: string, locator: PostgresqlLocator): string {
  return `pr:${sha256Hex(JSON.stringify([connectionId, postgresqlLocatorKey(locator)]))}`;
}

/**
 * The rows that lead to an object, root first (Reveal): the root, the database,
 * the schema, and the `Other objects` row for a kind that is not a relation; the last is the
 * object's own row. A schema row the tree folds into its database opens with no effect.
 */
export function postgresqlRevealPath(
  connectionId: string,
  locator: PostgresqlLocator
): { open: string[]; row: string } {
  const root = `connection:${connectionId}`;
  const database: PostgresqlLocator = {
    version: 1,
    providerId: 'postgresql',
    kind: 'database',
    database: locator.database
  };
  if (locator.kind === 'database') {
    return { open: [root], row: postgresqlResourceRowId(connectionId, database) };
  }
  const schema: Extract<PostgresqlLocator, { kind: 'schema' }> = {
    version: 1,
    providerId: 'postgresql',
    kind: 'schema',
    database: locator.database,
    schema: locator.schema
  };
  const databaseRow = postgresqlResourceRowId(connectionId, database);
  if (locator.kind === 'schema') {
    return { open: [root, databaseRow], row: postgresqlResourceRowId(connectionId, schema) };
  }
  return {
    open: [
      root,
      databaseRow,
      postgresqlResourceRowId(connectionId, schema),
      ...(isPostgresqlRelationKind(locator.kind)
        ? []
        : [navigationGroupId(connectionId, schema, POSTGRESQL_OTHER_ROW.id)])
    ],
    row: postgresqlResourceRowId(connectionId, locator)
  };
}

/** Whether a row ID is a PostgreSQL catalog row's, whose expansion its connection's key saves. */
export function isPostgresqlNavigationRowId(id: string): boolean {
  return id.startsWith('nav:') || id.startsWith('pr:');
}

/** An item's display name: a routine with its input signature. */
export function postgresqlItemLabel(item: PostgresqlCatalogItem): string {
  const { metadata } = item;
  if (metadata.kind === 'function' || metadata.kind === 'procedure') {
    return `${item.name}(${metadata.signature})`;
  }
  return item.name;
}

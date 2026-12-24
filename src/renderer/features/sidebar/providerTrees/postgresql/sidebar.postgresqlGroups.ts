/**
 * The rows that group a PostgreSQL schema's objects by kind, and the `Other objects` row over the
 * kinds the tree does not list by default.
 */
import type { PostgresqlListingRequest } from '@renderer/data/queries/catalog/postgresqlCatalog';
import type { PostgresqlCatalogItem } from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  navigationGroupId,
  POSTGRESQL_NAVIGATION_GROUPS,
  POSTGRESQL_OTHER_GROUPS,
  POSTGRESQL_OTHER_ROW,
  POSTGRESQL_RELATION_GROUPS
} from '@shared/providers/postgresql/postgresqlNavigation';

export type SchemaLocator = Extract<PostgresqlLocator, { kind: 'schema' }>;

/** A schema's group row: its ID and the group. */
export interface PostgresqlGroupRow {
  id: string;
  groupId: string;
  label: string;
  noun: string;
  kinds: PostgresqlListingRequest['kinds'];
}

export function createGroupRows(connectionId: string) {
  /** The kind groups and the `Other objects` row of each schema, by its row ID: hashed once. */
  const groupRows = new Map<string, readonly PostgresqlGroupRow[]>();
  const otherRows = new Map<string, PostgresqlGroupRow>();
  function groupsOf(schema: PostgresqlCatalogItem): readonly PostgresqlGroupRow[] {
    let rows = groupRows.get(schema.id);
    if (!rows) {
      const locator = schema.locator as SchemaLocator;
      rows = POSTGRESQL_NAVIGATION_GROUPS.map((group) => ({
        id: navigationGroupId(connectionId, locator, group.id),
        groupId: group.id,
        label: group.label,
        noun: group.noun,
        kinds: group.kinds
      }));
      groupRows.set(schema.id, rows);
      otherRows.set(schema.id, {
        id: navigationGroupId(connectionId, locator, POSTGRESQL_OTHER_ROW.id),
        groupId: POSTGRESQL_OTHER_ROW.id,
        label: POSTGRESQL_OTHER_ROW.label,
        noun: 'other objects',
        kinds: POSTGRESQL_OTHER_GROUPS.flatMap((group) => group.kinds).sort()
      });
    }
    return rows;
  }
  function otherRowOf(schema: PostgresqlCatalogItem): PostgresqlGroupRow {
    groupsOf(schema);
    return otherRows.get(schema.id) as PostgresqlGroupRow;
  }
  const isRelationGroup = (row: PostgresqlGroupRow) =>
    POSTGRESQL_RELATION_GROUPS.some((group) => group.id === row.groupId);

  /** `rowId` is a group row of a schema whose rows were made. */
  function hasGroupRow(rowId: string): boolean {
    for (const groups of groupRows.values())
      if (groups.some((row) => row.id === rowId)) return true;
    for (const row of otherRows.values()) if (row.id === rowId) return true;
    return false;
  }

  return { groupsOf, otherRowOf, isRelationGroup, hasGroupRow };
}

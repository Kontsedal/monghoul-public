/**
 * What Hide and Show Again read of a PostgreSQL row: whether the member's tree options show it, and
 * the names of its siblings.
 */
import {
  isPostgresqlRelationKind,
  POSTGRESQL_RELATION_GROUPS
} from '@shared/providers/postgresql/postgresqlNavigation';
import { type RowVisibility, rowVisibility } from '../../rows/sidebar.hiddenRows';
import type { PostgresqlMenuTarget } from '../../sidebar.targets';
import type { PostgresqlNavigationApi } from './sidebar.postgresqlNavigation';

/**
 * A row's visibility under the member's tree options, with the names of its container's listed
 * children: the databases, a database's schemas, or a schema's tables and views.
 */
export function visibilityAt(
  member: PostgresqlNavigationApi,
  path: string[],
  name: string
): RowVisibility {
  const listings = member.listings.peek();
  const itemsAt = (rowId: string) => listings.get(rowId)?.listing?.items ?? [];
  const named = (rowId: string, kind: string, wanted: string | undefined) =>
    itemsAt(rowId).find((item) => item.kind === kind && item.name === wanted);
  const rootId = `connection:${member.connectionId}`;
  const database = path.length > 0 ? named(rootId, 'database', path[0]) : undefined;
  const schema = database && path.length > 1 ? named(database.id, 'schema', path[1]) : undefined;
  const listed =
    path.length === 0
      ? itemsAt(rootId)
      : path.length === 1
        ? database
          ? itemsAt(database.id)
          : []
        : schema
          ? member
              .groupsOf(schema)
              .filter((group) =>
                POSTGRESQL_RELATION_GROUPS.some((kind) => kind.id === group.groupId)
              )
              .flatMap((group) => itemsAt(group.id))
          : [];
  return rowVisibility(
    member.tree.peek(),
    { providerId: 'postgresql', connectionId: member.connectionId, path, name },
    listed.map((item) => item.name),
    member.ownDatabase.peek()
  );
}

/** The visibility of a database, schema or relation target; undefined for any other target. */
export function visibilityOfTarget(
  member: PostgresqlNavigationApi,
  target: PostgresqlMenuTarget
): RowVisibility | undefined {
  if (target.type === 'postgresqlDatabase') {
    return visibilityAt(member, [], target.locator.database);
  }
  if (target.type === 'postgresqlSchema') {
    return visibilityAt(member, [target.locator.database], target.locator.schema);
  }
  if (target.type === 'postgresqlObject' && isPostgresqlRelationKind(target.locator.kind)) {
    const { database, schema } = target.locator;
    return visibilityAt(member, [database, schema], target.label);
  }
  return undefined;
}

/** Where Reveal goes in a PostgreSQL connection's tree (`PostgresqlTree.revealOf`). */
import type { Ctx } from '@kontsedal/olas-core';
import type { PostgresqlCatalogItem } from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  isPostgresqlRelationKind,
  isPostgresqlSystemSchema,
  postgresqlRevealPath
} from '@shared/providers/postgresql/postgresqlNavigation';
import { DEFAULT_POSTGRESQL_TREE } from '@shared/providers/providerUiState';
import { isChildVisible } from '@shared/tree/treeChildFilters';
import { drawsHiddenRow } from '../../rows/sidebar.hiddenRows';
import { hiddenRowId } from '../../utils/hiddenRowIds';
import { isShownDatabase } from '../sidebar.sqlRows';
import type { PostgresqlNavigationApi } from './sidebar.postgresqlNavigation';

/** The rows to open and the row to focus, or why the tree options hide the row. */
export async function revealPostgresqlRow(
  ctx: Ctx,
  member: PostgresqlNavigationApi | undefined,
  connectionId: string,
  locator: PostgresqlLocator
): Promise<{ open: string[]; row: string } | { hidden: string }> {
  // A connection never opened has no member: its stored options decide.
  const options =
    member?.tree.peek() ??
    (await ctx.deps.trpc.uiState.getProviderState
      .query({ connectionId })
      .then((state) => state.tree)
      .catch(() => DEFAULT_POSTGRESQL_TREE));
  // The filter never hides the profile's own database, as on ClickHouse.
  const own =
    member?.ownDatabase.peek() ??
    (await ctx.deps.trpc.providerProfiles.get
      .query({ connectionId })
      .then((view) =>
        view.availability === 'available' && view.providerId === 'postgresql'
          ? view.config.database
          : undefined
      )
      .catch(() => undefined));
  const { database } = locator;
  const databaseHidden = !isShownDatabase(database, options, own);
  // A hidden database shows under the root's hidden row, which draws no system name alone.
  if (databaseHidden && !drawsHiddenRow('postgresql', [], [database])) {
    return { hidden: `The connection's database filter hides the database ${database}.` };
  }
  if (
    locator.kind !== 'database' &&
    !options.showSystemSchemas &&
    isPostgresqlSystemSchema(locator.schema)
  ) {
    return { hidden: "The connection's tree options hide system schemas." };
  }
  if (
    locator.kind !== 'database' &&
    locator.kind !== 'schema' &&
    !isPostgresqlRelationKind(locator.kind) &&
    !options.showAllKinds
  ) {
    return {
      hidden: "The connection's tree options hide sequences, functions, procedures and types."
    };
  }
  const path = postgresqlRevealPath(connectionId, locator);
  const databaseRow = path.open[1];
  if (locator.kind === 'schema' && databaseRow) {
    const folded: PostgresqlCatalogItem | undefined = member?.foldedSchemaOf(databaseRow);
    if (folded?.id === path.row) return { open: path.open.slice(0, 1), row: databaseRow };
  }
  // A hidden row opens too, so a row a child rule hides shows, dim, under it.
  const hidden = [
    databaseHidden ? path.open[0] : undefined,
    locator.kind !== 'database' && !isChildVisible(options, [database], locator.schema)
      ? databaseRow
      : undefined,
    isPostgresqlRelationKind(locator.kind) &&
    locator.kind !== 'database' &&
    locator.kind !== 'schema' &&
    !isChildVisible(options, [database, locator.schema], locator.name)
      ? path.open[2]
      : undefined
  ].flatMap((id) => (id === undefined ? [] : [hiddenRowId(id)]));
  return { open: [...path.open, ...hidden], row: path.row };
}

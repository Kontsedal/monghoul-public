/**
 * The details of one PostgreSQL object: the SQL details window
 * (`../catalogDetails.controller.ts`) with PostgreSQL's describe,
 * its quoted name and its Browse. The read runs no routine, reads no sequence value and fills no
 * materialized view.
 */
import {
  type PostgresqlObjectLocator,
  postgresqlDdlQuery,
  postgresqlDetailsQuery
} from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  type PostgresqlBrowse,
  type PostgresqlResourceDescription,
  qualifiedName
} from '@shared/providers/postgresql/postgresqlDescription';
import type { PostgresqlRelationLocator } from '@shared/providers/providerTab';
import {
  type CatalogDetailsProblem,
  type CatalogDetailsProps,
  createCatalogDetailsController
} from '../catalogDetails.controller';

export type PostgresqlDetailsModalProps = CatalogDetailsProps<PostgresqlObjectLocator>;

/** Why the details are not there. */
export type PostgresqlDetailsProblem = CatalogDetailsProblem;

const KIND_WORD: Record<PostgresqlObjectLocator['kind'], string> = {
  table: 'Table',
  view: 'View',
  'materialized-view': 'Materialized view',
  'foreign-table': 'Foreign table',
  sequence: 'Sequence',
  function: 'Function',
  procedure: 'Procedure',
  type: 'Type'
};

const TABLE_KINDS = new Set(['table', 'foreign-table']);

export const postgresqlDetailsModalController = createCatalogDetailsController<
  PostgresqlObjectLocator,
  PostgresqlResourceDescription,
  PostgresqlBrowse
>({
  query: postgresqlDetailsQuery,
  // A table's CREATE text. A view's Definition section shows its SELECT
  // already, so it has none here; Copy DDL on its tree row copies its CREATE VIEW.
  ddl: {
    query: postgresqlDdlQuery,
    hasDdl: (locator) => TABLE_KINDS.has(locator.kind)
  },
  nameOf: qualifiedName,
  kindLabelOf: (locator) => KIND_WORD[locator.kind],
  // A relation's Browse, as the description says it: available, or why not.
  browseOf: (described) => ('browse' in described ? described.browse : null),
  browseLocatorOf: (locator) => locator as PostgresqlRelationLocator
});

/**
 * One open PostgreSQL listing of the sidebar: the root's
 * databases, a database's schemas, or a schema group's objects. It is the SQL listing member
 * (`sidebar.sqlListing.ts`) with PostgreSQL's cached read and server page.
 */
import {
  type PostgresqlListingRequest,
  postgresqlListingQuery,
  refreshPostgresqlPage
} from '@renderer/data/queries/catalog/postgresqlCatalog';
import type { PostgresqlCatalogItem } from '@shared/providers/postgresql/postgresqlCatalog';
import {
  createSqlListingMember,
  type SqlListingApi,
  type SqlListingProblem,
  type SqlListingProps,
  type SqlListingView
} from '../sidebar.sqlListing';

export type PostgresqlListingProblem = SqlListingProblem;
export type PostgresqlListingView = SqlListingView<PostgresqlCatalogItem>;
export type PostgresqlListingProps = SqlListingProps<PostgresqlListingRequest>;
export type PostgresqlListingApi = SqlListingApi<PostgresqlCatalogItem>;

export const postgresqlListingMember = createSqlListingMember<
  PostgresqlCatalogItem,
  PostgresqlListingRequest
>({
  query: postgresqlListingQuery,
  refreshPage: refreshPostgresqlPage
});

/**
 * A PostgreSQL favorite's saved work.
 *
 * `favorite_queries.provider_request` holds the whole `SqlRequest`, which is the
 * authority: the target, the schema, the SQL and the parameters. `code` and `db_name` mirror its
 * text and database, so the lists, the search and the quota read one column for every engine.
 * `provider_view_state` holds the draft's view. A row this build cannot read keeps its bytes:
 * it lists with its `code`, and nothing opens, syncs or edits its payload.
 */
import type { ChartConfig } from '../../chart/chartConfig';
import type { CommandRequest } from '../command/commandRequest';
import type { ProviderResultView, ProviderTableState } from '../providerTab';
import type { SqlRequest } from '../sql/sqlRequest';

/**
 * A favorite's request: a SQL engine's, or a command engine's. A reader
 * tells them apart by `kind`.
 */
export type FavoriteRequest = SqlRequest | CommandRequest;

/** The view a PostgreSQL favorite opens with: the draft's result view, table and chart. */
export interface PostgresqlFavoriteView {
  view: ProviderResultView;
  table: ProviderTableState;
  chart?: ChartConfig;
}

/**
 * Why a saved favorite's payload cannot be read: a request of a newer version, a request that
 * does not validate, or a provider this build does not know.
 */
export type FavoriteUnavailable = 'version' | 'request' | 'provider';

/** The PostgreSQL fields of a favorite as the router hands it out. */
export interface PostgresqlFavoriteFields {
  request?: FavoriteRequest;
  providerView?: PostgresqlFavoriteView;
  unavailable?: FavoriteUnavailable;
}

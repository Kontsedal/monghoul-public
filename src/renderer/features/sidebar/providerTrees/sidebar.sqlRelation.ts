/**
 * The children of an open SQL table, view or other relation row: its
 * columns and indexes, from the `describe` read the details window uses. One member per open
 * relation row, built while the row is open, so a closed row reads nothing. The engine's tree
 * query keeps the read 60 seconds, so opening and closing a row does not ask the server each
 * time. Refresh on the row reads again. PostgreSQL, ClickHouse and SQLite share it.
 */
import { computed, createQuery, defineController } from '@kontsedal/olas-core';
import {
  type ClickhouseObjectLocator,
  clickhouseTreeDescriptionQuery
} from '@renderer/data/queries/catalog/clickhouseCatalog';
import {
  catalogErrorCode,
  type PostgresqlObjectLocator,
  postgresqlTreeDescriptionQuery
} from '@renderer/data/queries/catalog/postgresqlCatalog';
import { sqliteTreeDescriptionQuery } from '@renderer/data/queries/catalog/sqliteCatalog';
import type { ClickhouseObjectDescription } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { PostgresqlRelationDescription } from '@shared/providers/postgresql/postgresqlDescription';
import type { SqliteObjectDescription } from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';

/** What an open relation row shows under it. */
export type SqlRelationView =
  | { state: 'loading' }
  | {
      state: 'ready';
      description:
        | PostgresqlRelationDescription
        | ClickhouseObjectDescription
        | SqliteObjectDescription;
    }
  | { state: 'problem'; text: string };

export type SqlRelationProps = {
  rowId: string;
  connectionId: string;
  revision: number;
} & (
  | { providerId: 'postgresql'; locator: PostgresqlObjectLocator }
  | { providerId: 'clickhouse'; locator: ClickhouseObjectLocator }
  | { providerId: 'sqlite'; locator: SqliteLocator }
);

/** The words of a relation that cannot be read, as the listings and the details window say. */
export const RELATION_PROBLEM_TEXT = {
  denied: 'No access',
  missing: 'No longer exists',
  noSavedPassword: 'The connection does not save its password',
  error: 'Could not read the columns'
} as const;

export const sqlRelationMember = defineController((ctx, props: SqlRelationProps) => {
  const sub =
    props.providerId === 'clickhouse'
      ? createQuery(ctx, clickhouseTreeDescriptionQuery, {
          key: () => [props.connectionId, props.revision, props.locator]
        })
      : props.providerId === 'sqlite'
        ? createQuery(ctx, sqliteTreeDescriptionQuery, {
            key: () => [props.connectionId, props.revision, props.locator]
          })
        : createQuery(ctx, postgresqlTreeDescriptionQuery, {
            key: () => [props.connectionId, props.revision, props.locator]
          });
  const view = computed<SqlRelationView>(() => {
    const described = sub.data.value;
    if (described && 'columns' in described) return { state: 'ready', description: described };
    const error = sub.error.value;
    if (error === undefined || error === null) return { state: 'loading' };
    const code = catalogErrorCode(error);
    if (code === 'CATALOG_ACCESS_DENIED' || code === 'FORBIDDEN') {
      return { state: 'problem', text: RELATION_PROBLEM_TEXT.denied };
    }
    if (code === 'CATALOG_NOT_FOUND' || code === 'NOT_FOUND') {
      return { state: 'problem', text: RELATION_PROBLEM_TEXT.missing };
    }
    if (code === 'PASSWORD_REQUIRED') {
      return { state: 'problem', text: RELATION_PROBLEM_TEXT.noSavedPassword };
    }
    return { state: 'problem', text: RELATION_PROBLEM_TEXT.error };
  });
  return {
    rowId: props.rowId,
    view,
    refresh(): void {
      void sub.refetch().catch(() => {});
    }
  };
});

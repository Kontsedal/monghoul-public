/**
 * SQLite's script executor: the shared script executor with no session.
 * Each statement runs as a single Run does, in its own host from the pool, with its own deadline,
 * Stop and log row.
 */
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { sqliteActivityTarget } from '../../../operations/activity/sqliteTarget';
import {
  createSqlScriptExecutor,
  type SqlScriptExecutorDeps
} from '../../sql/run/sqlScriptExecutor';
import { SQLITE_VALUE_FORMAT } from './sqliteResult';

/** A column of the summary table, in SQLite's shape: `INTEGER` or `TEXT`. */
function sqliteSummaryColumn(
  ordinal: number,
  name: string,
  category: 'integer' | 'text'
): SqlColumn {
  return {
    id: `c${ordinal}`,
    ordinal,
    name,
    typeName: category === 'integer' ? 'INTEGER' : 'TEXT',
    format: SQLITE_VALUE_FORMAT,
    category
  };
}

export function createSqliteScriptExecutor(
  deps: Omit<SqlScriptExecutorDeps, 'providerId' | 'open' | 'column' | 'logTarget'>
) {
  return createSqlScriptExecutor({
    ...deps,
    providerId: SQLITE_PROVIDER_ID,
    column: sqliteSummaryColumn,
    logTarget: (input) =>
      sqliteActivityTarget({
        id: input.profile.id,
        name: input.profile.name,
        configRevision: input.configRevision
      })
  });
}

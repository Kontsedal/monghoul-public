/**
 * ClickHouse's script executor: the shared script executor with no session.
 * ClickHouse has no transaction and no session here, so each statement runs on its own request, as
 * a single Run does, with its own receipt for a write. Each statement's client deadline is the
 * server's time limit plus `CH_CLIENT_DEADLINE_EXTRA_MS`, as a Run's is, so the server
 * ends a slow statement first, with its own error.
 */
import { CH_CLIENT_DEADLINE_EXTRA_MS } from '@shared/providers/clickhouse/clickhouseLimits';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { clickhouseTarget } from '../../../operations/activity/clickhouseTarget';
import {
  createSqlScriptExecutor,
  type SqlScriptExecutorDeps
} from '../../sql/run/sqlScriptExecutor';
import { CLICKHOUSE_VALUE_FORMAT } from './clickhouseResult';

/** A column of the summary table, in ClickHouse's shape: `UInt64` or `String`. */
function clickhouseSummaryColumn(
  ordinal: number,
  name: string,
  category: 'integer' | 'text'
): SqlColumn {
  return {
    id: `c${ordinal}`,
    ordinal,
    name,
    typeName: category === 'integer' ? 'UInt64' : 'String',
    format: CLICKHOUSE_VALUE_FORMAT,
    category
  };
}

export function createClickhouseScriptExecutor(
  deps: Omit<SqlScriptExecutorDeps, 'providerId' | 'open' | 'column' | 'logTarget'>
) {
  return createSqlScriptExecutor({
    ...deps,
    providerId: CLICKHOUSE_PROVIDER_ID,
    run: (input) =>
      deps.run({
        ...input,
        executionOptions: {
          ...input.executionOptions,
          timeoutMs: input.executionOptions.timeoutMs + CH_CLIENT_DEADLINE_EXTRA_MS
        }
      }),
    column: clickhouseSummaryColumn,
    logTarget: (input) =>
      clickhouseTarget(
        { id: input.profile.id, name: input.profile.name, configRevision: input.configRevision },
        input.request.database
      )
  });
}

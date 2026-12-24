import type { QueryResult } from '@shared/types';
import type { MCPToolResult } from '../approval/approvalBroker';

/**
 * The answer an assistant gets for a query result: `result_get` for a tab, `operation_get`
 * and `result_get` for a claimed review. One shape, so the two cannot
 * drift: `{status, executionTimeMs, collectionName, hasMore, resultLimit, data, error, logs?,
 * explainStats?}`.
 */
export function queryResultAnswer(
  result: QueryResult,
  extra: Record<string, unknown> = {}
): MCPToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            status: result.error ? 'error' : 'success',
            ...extra,
            executionTimeMs: result.executionTimeMs,
            collectionName: result.collectionName,
            hasMore: result.hasMore,
            resultLimit: result.resultLimit,
            data: result.value,
            error: result.error,
            ...(result.logs?.length ? { logs: result.logs } : {}),
            ...(result.explainStats ? { explainStats: result.explainStats } : {})
          },
          null,
          2
        )
      }
    ]
  };
}

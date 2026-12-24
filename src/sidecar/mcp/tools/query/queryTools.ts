/**
 * `query_execute`: one tool for every engine. The handler checks the saved profile against the
 * request's engine, then hands the call to its engine's path: `mongoQueryExecute.ts`,
 * `sqlQueryExecute.ts` or `redisQueryExecute.ts`. `query_explain` shares its operations
 * (`queryOperations.ts`), so an ID is one operation across both tools.
 */
import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PROFILE_NOT_FOUND, PROVIDER_UNAVAILABLE } from '@shared/providers/providerErrors';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { z } from 'zod';
import { providerRegistry } from '../../../providers/providerRegistry';
import { queryExecuteOutputSchema, rejectedAnswer } from '../../answers/operationAnswers';
import type { MCPToolContext } from '../../mcpToolContext';
import { registerQueryExplain } from './explainTool';
import { executeMongoQuery } from './mongoQueryExecute';
import { QUERY_EXECUTE_DESCRIPTION } from './queryExecuteText';
import { createQueryOperations } from './queryOperations';
import { presentationSchema, queryRequestSchema } from './queryRequest';
import type { QueryReviewContext } from './queryReviews';
import { executeRedisQuery } from './redisQueryExecute';
import { executeSqlQuery } from './sqlQueryExecute';
import { DEFAULT_WAIT_MS, MAX_WAIT_MS } from './waits';

export function registerQueryTools(server: MCPServer, deps: MCPToolContext) {
  const { connectionService } = deps;
  const operations = createQueryOperations(deps);
  const { exclusiveSetup, settledWithin, operationAnswer, afterDecisionOf } = operations;

  /** The review half of the tool, shared by every engine (`queryReviews.ts`). */
  const reviewContext: QueryReviewContext = {
    deps,
    settledWithin,
    operationAnswer,
    afterDecision: afterDecisionOf(operationAnswer)
  };

  server.registerTool(
    'query_execute',
    {
      description: QUERY_EXECUTE_DESCRIPTION,
      inputSchema: z.strictObject({
        operationId: z
          .string()
          .describe(
            'A new ID for this query: the server_info generation, a dot, then 1-64 of A-Z a-z 0-9 _ -'
          ),
        connectionId: z.string().describe('Connection ID'),
        request: queryRequestSchema,
        limits: z
          .strictObject({
            resultLimit: z
              .number()
              .int()
              .min(1)
              .optional()
              .describe(
                "Maximum number of documents a cursor returns (default: 1000), or of rows a SQL read returns (1-10000, default: the connection's cap)"
              )
          })
          .optional(),
        presentation: presentationSchema.optional(),
        waitMs: z
          .number()
          .int()
          .min(0)
          .max(MAX_WAIT_MS)
          .optional()
          .describe(
            `How long to wait for the result, in milliseconds (default ${DEFAULT_WAIT_MS}, at most ${MAX_WAIT_MS}). 0 answers at once.`
          )
      }),
      outputSchema: queryExecuteOutputSchema
    },
    async ({ operationId, connectionId, request, limits, presentation, waitMs }, extra) => {
      // One deadline shared by the review hold and the run's wait.
      const deadline = Date.now() + (waitMs ?? DEFAULT_WAIT_MS);
      const left = () => Math.max(0, deadline - Date.now());
      const resultLimit = limits?.resultLimit;
      const title = presentation?.title;

      // Before the approval branch, so no review opens a tab bound to nothing.
      const providerId = await deps.profileService.providerOf(connectionId);
      const connection =
        providerId === MONGODB_PROVIDER_ID ? await connectionService.getById(connectionId) : null;
      if (providerId === undefined || (providerId === MONGODB_PROVIDER_ID && !connection)) {
        return rejectedAnswer(
          { code: PROFILE_NOT_FOUND, message: `Connection ${connectionId} not found` },
          operationId
        );
      }
      if (!connection && !providerRegistry.has(providerId)) {
        return rejectedAnswer(
          {
            code: PROVIDER_UNAVAILABLE,
            message: `Connection ${connectionId} is unavailable: this version of Monghoul cannot use its database type.`
          },
          operationId
        );
      }
      if (providerId !== request.providerId) {
        // The saved profile must match request.providerId before any resource is taken.
        return rejectedAnswer(
          {
            code: 'PROVIDER_MISMATCH',
            message: `This connection's database type is ${providerId}, and the request is for ${request.providerId}.`
          },
          operationId
        );
      }
      // A command engine's request takes its own arm.
      if (request.kind === 'command') {
        return executeRedisQuery(
          { deps, exclusiveSetup, operationAnswer, review: reviewContext },
          {
            operationId,
            connectionId,
            request,
            resultLimit,
            mode: presentation?.mode,
            title,
            extra,
            left
          }
        );
      }
      if (request.providerId !== MONGODB_PROVIDER_ID) {
        return executeSqlQuery(
          { deps, exclusiveSetup, operationAnswer, review: reviewContext },
          {
            operationId,
            connectionId,
            request,
            resultLimit,
            mode: presentation?.mode,
            title,
            extra,
            left
          }
        );
      }
      if (!connection)
        return rejectedAnswer(
          { code: PROFILE_NOT_FOUND, message: `Connection ${connectionId} not found` },
          operationId
        );
      return executeMongoQuery(
        { deps, exclusiveSetup, operationAnswer, review: reviewContext },
        {
          operationId,
          connectionId,
          connection,
          database: request.database,
          code: request.text,
          resultLimit,
          mode: presentation?.mode,
          title,
          extra,
          left
        }
      );
    }
  );

  // Shares the setup lock, waits and review, so an id is one operation across both tools.
  registerQueryExplain(server, { deps, ...operations });
}

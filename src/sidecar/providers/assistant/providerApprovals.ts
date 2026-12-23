import type { MCPScope } from '@shared/mcp/mcpScope';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { queryResultAnswer } from '../../mcp/answers/queryAnswer';
import type { MCPToolResult } from '../../mcp/approval/approvalBroker';
import type { ApprovalBroker } from '../../mcp/approval/approvalContract';
import { logger, serializeError } from '../../platform/logger';
import { procedure, requireConnection, router } from '../../trpc';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import type { CommandProviders } from '../command/commandProviders';
import type { ConnectionService } from '../mongodb/catalog/connectionService';
import { mongoRunInput } from '../mongodb/script/mongoQueryExecutor';
import { RequestConflictError } from '../providerUnavailable';
import { approveRedisReview } from '../redis/assistant/redisApprovals';
import type { CoordinatedOutcome, QueryRunCoordinator } from '../run/queryRunCoordinator';
import type { SqlProviders } from '../sql/run/sqlProviders';
import { approveSqlReview, isClaimed } from '../sql/sqlApprovals';
import { assistantStatementRefusal } from '../sql/sqlNamedScope';

/**
 * The atomic approval of an assistant's query.
 *
 * One server operation claims the pending review and registers its run under the review's own
 * operation ID, with nothing awaited between the two: a second click, an expiry or a reject
 * cannot land between them, and no later Run can borrow the approval. The run is the user's (the
 * user sandbox, with the network globals) and is logged as MCP. Its own outcome settles the
 * review and its audit row; a later run of the tab never answers for it.
 */

/** A review whose profile changed after the assistant asked. */
const STALE_REVIEW_TEXT =
  "The connection's settings changed after the assistant asked. Reject this request and ask the assistant again.";
/** The stored query is not the one the user reviewed. */
export const CHANGED_QUERY_TEXT =
  'The query changed after you reviewed it. Check it and approve it again.';
/** The tab now targets another connection or database than the review named. */
export const TARGET_CHANGED_TEXT =
  "The tab's connection or database changed after the assistant asked. Switch it back, or reject this request.";
/** No pending review of this tab under this ID. */
export const NO_REVIEW_TEXT =
  'This request is no longer waiting for a decision. It was answered or it expired.';

export interface ProviderApprovalsDeps {
  workspaceModel: WorkspaceModel;
  connectionService: ConnectionService;
  queryRunCoordinator: QueryRunCoordinator;
  approvalBroker: ApprovalBroker;
  /** The SQL engines of this runtime, whose run an approved draft takes. */
  sqlProviders: SqlProviders;
  /** AI Access's scope now, for the databases an edited SQL draft names. */
  mcpScope?: () => MCPScope | null | undefined;
  /** The command engines, whose run an approved Redis console takes. */
  commandProviders?: CommandProviders;
}

export function createProviderApprovalsRouter(deps: ProviderApprovalsDeps) {
  const { workspaceModel, connectionService, queryRunCoordinator, approvalBroker } = deps;
  const sql = deps.sqlProviders;

  return router({
    approveAndExecute: procedure
      .input(
        z
          .object({
            tabId: z.string(),
            approvalId: z.string(),
            /** The review's own operation ID, from the approval. */
            operationId: z.string(),
            /**
             * `writeConfirmationDigest` of what the user reviewed: the connection, the revision
             * the review captured, the database and the code.
             */
            expectedDigest: z.string().length(64),
            /** The user ticked the card's write-protection override. */
            overrideWriteProtection: z.boolean(),
            /**
             * A SQL draft's request revision the user saw; with it,
             * `expectedDigest` is the draft's `sqlReviewDigest`. A Redis console's too,
             * whose digest stays `writeConfirmationDigest` of its text.
             */
            expectedRequestRevision: z.number().int().min(1).optional()
          })
          .strict()
      )
      .mutation(async (req) => {
        const { tabId, approvalId, operationId, expectedDigest } = req.input;
        const approval = approvalBroker.get(approvalId);
        if (
          approval?.kind !== 'query' ||
          approval.tabId !== tabId ||
          approval.operationId !== operationId
        ) {
          throw new TRPCError({ code: 'NOT_FOUND', message: NO_REVIEW_TEXT });
        }
        // A claim that already happened answers with its run, never a second one.
        if (isClaimed(approval.status)) return { state: 'accepted' as const, operationId };
        if (approval.status !== 'pending') {
          throw new TRPCError({ code: 'CONFLICT', message: NO_REVIEW_TEXT });
        }

        const reviewed = await workspaceModel.getTab(tabId);
        // A SQL draft's review: the same claim, its engine's checks.
        if (reviewed?.type === 'provider-query') {
          const adapter = sql.of(reviewed.providerId);
          const run = adapter?.run;
          if (!adapter || !run) {
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: NO_REVIEW_TEXT });
          }
          return approveSqlReview(
            {
              queryRunCoordinator,
              approvalBroker,
              run,
              // The edited text: SQLite's file path, then the allowlist.
              namedScope: (text, plan) =>
                assistantStatementRefusal(
                  adapter,
                  deps.mcpScope?.(),
                  reviewed.connectionId,
                  reviewed.request.database,
                  text,
                  plan
                )
            },
            {
              approval,
              tab: reviewed,
              operationId,
              expectedDigest,
              expectedRequestRevision: req.input.expectedRequestRevision,
              overrideWriteProtection: req.input.overrideWriteProtection
            },
            {
              stale: STALE_REVIEW_TEXT,
              changed: CHANGED_QUERY_TEXT,
              targetChanged: TARGET_CHANGED_TEXT,
              noReview: NO_REVIEW_TEXT
            }
          );
        }
        // A Redis console's review: the same claim, Redis's checks.
        if (reviewed?.type === 'redis') {
          return approveRedisReview(
            {
              queryRunCoordinator,
              approvalBroker,
              ...(deps.mcpScope ? { scope: deps.mcpScope } : {}),
              ...(deps.commandProviders?.of('redis')?.run
                ? { run: deps.commandProviders.of('redis')?.run }
                : {})
            },
            {
              approval,
              tab: reviewed,
              operationId,
              expectedDigest,
              expectedRequestRevision: req.input.expectedRequestRevision,
              // The card's tick, for a write on a protected profile.
              overrideWriteProtection: req.input.overrideWriteProtection
            },
            {
              stale: STALE_REVIEW_TEXT,
              changed: CHANGED_QUERY_TEXT,
              targetChanged: TARGET_CHANGED_TEXT,
              noReview: NO_REVIEW_TEXT
            }
          );
        }
        const tab = await workspaceModel.getQueryTab(tabId);
        if (!tab) throw new TRPCError({ code: 'NOT_FOUND', message: NO_REVIEW_TEXT });
        // The review named a connection and a database; the tab's toolbar can switch both while
        // it waits. The revision, the digest, the run and the bypass all read the tab, so a
        // switched tab would carry the approval to a target nobody approved.
        if (tab.connectionId !== approval.connectionId || tab.dbName !== approval.dbName) {
          throw new TRPCError({ code: 'CONFLICT', message: TARGET_CHANGED_TEXT });
        }
        const connection = await requireConnection(connectionService, tab.connectionId);
        const capturedRevision = approval.configRevision ?? 1;
        if ((connection.configRevision ?? 1) !== capturedRevision) {
          throw new TRPCError({ code: 'CONFLICT', message: STALE_REVIEW_TEXT });
        }
        const digest = await writeConfirmationDigest({
          connectionId: connection.id,
          configRevision: capturedRevision,
          database: tab.dbName,
          code: tab.code
        });
        // Before the claim: a review AI Access no longer allows stays pending, and the user can
        // restore the scope or reject it. After the claim, the
        // review would be spent with nothing running.
        const authorization = {
          kind: 'mcp' as const,
          toolName: approval.toolName,
          scope: { connectionId: connection.id, database: tab.dbName }
        };
        const denied = queryRunCoordinator.authorize(authorization);
        if (denied !== undefined) {
          throw new TRPCError({ code: 'FORBIDDEN', message: denied });
        }
        if (digest !== expectedDigest) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: CHANGED_QUERY_TEXT,
            cause: new RequestConflictError(operationId)
          });
        }

        // From here to the registration nothing is awaited: one critical section.
        const claim = approvalBroker.claimQuery(approvalId, {
          // The same encoding on both sides: the submitted request's confirmation
          // digest against the one of what the user approved.
          modifiedByUser: approval.reviewDigest !== undefined && approval.reviewDigest !== digest,
          executedDigest: digest
        });
        if (!claim.claimed) {
          if (claim.approval && isClaimed(claim.approval.status)) {
            return { state: 'accepted' as const, operationId };
          }
          throw new TRPCError({ code: 'CONFLICT', message: NO_REVIEW_TEXT });
        }
        const running = queryRunCoordinator.run({
          ...mongoRunInput({
            operationId,
            tabId,
            connection,
            database: tab.dbName,
            text: tab.code,
            ...(tab.readPreference === undefined ? {} : { readPreference: tab.readPreference }),
            ...(tab.mcpResultLimit === undefined ? {} : { resultLimit: tab.mcpResultLimit }),
            owner: { kind: 'user' },
            authorization,
            policy: {
              // The user approved it, so it runs as theirs; an assistant wrote it.
              sandboxOrigin: 'user',
              logOrigin: 'mcp',
              bypassWriteProtection:
                approval.writeProtection !== undefined && req.input.overrideWriteProtection
            }
          }),
          // Only the claim takes the review's reserved ID.
          reviewClaim: true
        });
        void running.then(
          (outcome) => settleReview(approvalBroker, approvalId, tabId, outcome),
          (error: unknown) => settleFailedReview(approvalBroker, approvalId, error)
        );
        return { state: 'accepted' as const, operationId };
      })
  });
}

/** The review's own run settles it: the answer the assistant reads, and the audit row. */
async function settleReview(
  approvalBroker: ApprovalBroker,
  approvalId: string,
  tabId: string,
  outcome: CoordinatedOutcome
): Promise<void> {
  const { result } = outcome;
  await approvalBroker.settleClaimedQuery(approvalId, {
    outcome:
      outcome.state === 'rejected'
        ? 'error'
        : outcome.status === 'success'
          ? 'success'
          : outcome.status,
    answer: queryResultAnswer(result, { tabId }),
    ...(result.error === undefined ? {} : { error: result.error }),
    ...(outcome.state === 'completed' && outcome.operationLogId !== undefined
      ? { operationLogId: outcome.operationLogId }
      : {}),
    ...(result.executionTimeMs === undefined ? {} : { durationMs: result.executionTimeMs })
  });
}

/** A run that threw: its message may name a host, so the assistant reads a fixed text. */
export const APPROVED_RUN_FAILED_TEXT = 'The approved query failed. Check the app log.';

async function settleFailedReview(
  approvalBroker: ApprovalBroker,
  approvalId: string,
  error: unknown
): Promise<void> {
  const message = APPROVED_RUN_FAILED_TEXT;
  logger.warn({ approvalId, error: serializeError(error) }, 'Approved query run failed');
  const answer: MCPToolResult = {
    content: [{ type: 'text', text: JSON.stringify({ status: 'error', error: message }, null, 2) }],
    isError: true
  };
  await approvalBroker.settleClaimedQuery(approvalId, { outcome: 'error', answer, error: message });
}

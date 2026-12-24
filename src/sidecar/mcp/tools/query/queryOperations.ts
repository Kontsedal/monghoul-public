/**
 * What `query_execute` and `query_explain` share for one operation ID, so an ID is one operation
 * across both tools: the setup lock, the wait for a run to settle, and the answer read from the
 * operation, never the tab.
 */
import { RESULT_API_VERSION } from '@shared/providers/resultEnvelope';
import { sleep } from '../../../platform/abort';
import { resultErrorText, resultOutcome } from '../../../providers/run/operationResults';
import {
  boundedAnswer,
  CANCELLED_BY_APP_TEXT,
  OPERATION_UNKNOWN,
  type QueryExecuteAnswer,
  REVIEW_EXPIRED,
  REVIEW_REJECTED,
  RUN_REFUSED,
  rejectedAnswer,
  reviewOf,
  v2Answer
} from '../../answers/operationAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';
import type { MCPToolContext } from '../../mcpToolContext';
import type { QueryReviewContext } from './queryReviews';

export interface QueryOperations {
  /** Waits for the setups of the same ID before this one; answers the release of this one. */
  exclusiveSetup(operationId: string): Promise<() => void>;
  /** Whether the operation settled within `ms`: a run in flight or a waiting review has not. */
  settledWithin(operationId: string, ms: number): Promise<boolean>;
  /** `accepted`, `review-required`, or `completed` with the bounded result. */
  operationAnswer(operationId: string, tabId?: string): Promise<MCPToolResult>;
  /** The run's answer if it settled within the wait after a review's decision. */
  afterDecisionOf(
    answer: QueryReviewContext['operationAnswer']
  ): QueryReviewContext['afterDecision'];
}

export function createQueryOperations(
  deps: Pick<MCPToolContext, 'queryRunCoordinator' | 'operationResults' | 'approvalBroker'>
): QueryOperations {
  const { queryRunCoordinator, operationResults, approvalBroker } = deps;
  const setups = new Map<string, Promise<void>>();

  /** Wait for the setups of the same ID before this one; answers the release of this one. */
  async function exclusiveSetup(operationId: string): Promise<() => void> {
    const prior = setups.get(operationId);
    let open!: () => void;
    const mine = new Promise<void>((resolve) => {
      open = resolve;
    });
    const chained = (prior ?? Promise.resolve()).then(() => mine);
    setups.set(operationId, chained);
    await prior;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      open();
      if (setups.get(operationId) === chained) setups.delete(operationId);
    };
  }

  /** Whether the operation settled within `ms`: a run in flight or a waiting review has not. */
  async function settledWithin(operationId: string, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    for (;;) {
      const kind = queryRunCoordinator.registry.lookup(operationId).kind;
      if (kind !== 'active' && kind !== 'pending') return true;
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await sleep(Math.min(100, left));
    }
  }

  /**
   * `accepted`, `review-required`, or `completed` with the bounded result, read from the
   * operation and never the tab, so a later run cannot answer for it.
   */
  async function operationAnswer(operationId: string, tabId?: string): Promise<MCPToolResult> {
    const read = await operationResults.read(operationId);
    if (read.kind === 'running') {
      const answer: QueryExecuteAnswer = {
        apiVersion: RESULT_API_VERSION,
        state: 'accepted',
        operationId,
        ...(tabId === undefined ? {} : { tabId }),
        message:
          'The query is running. Poll operation_get with this operationId, then read the result with result_get.'
      };
      return v2Answer(answer);
    }
    if (read.kind === 'awaiting-review') {
      const approval = approvalBroker.findByOperationId(operationId);
      if (approval?.tabId !== undefined) {
        return reviewRequired(operationId, approval.id, approval.tabId, approval.expiresAt);
      }
      return v2Answer({
        apiVersion: RESULT_API_VERSION,
        state: 'accepted',
        operationId,
        message: 'The query waits for the user. Poll operation_get with this operationId.'
      });
    }
    if (read.kind === 'unknown') {
      return rejectedAnswer(
        { code: OPERATION_UNKNOWN, message: 'No operation of this app has this ID.' },
        operationId
      );
    }
    if (read.kind === 'expired') {
      return rejectedAnswer(
        {
          code: 'OPERATION_EXPIRED',
          message:
            'This operation ended and its result is no longer held. Never resend a write with a new ID automatically.'
        },
        operationId
      );
    }
    if (read.status === 'rejected') {
      return rejectedAnswer(
        { code: RUN_REFUSED, message: resultErrorText(read) ?? 'The run was refused.' },
        operationId
      );
    }
    const outcome = resultOutcome(read);
    const answer = boundedAnswer(
      (budget): QueryExecuteAnswer => ({
        apiVersion: RESULT_API_VERSION,
        state: 'completed',
        operationId,
        ...(read.target.tabId === undefined ? {} : { tabId: read.target.tabId }),
        outcome,
        ...reviewOf(approvalBroker.findByOperationId(operationId), read.receipt),
        result: operationResults.envelope(read, budget) as QueryExecuteAnswer['result']
      })
    );
    // A failed or stopped run is a failed call for the audit trail.
    return v2Answer(answer, outcome !== 'success');
  }

  function reviewRequired(
    operationId: string,
    approvalId: string,
    tabId: string,
    expiresAt: number
  ): MCPToolResult {
    const answer: QueryExecuteAnswer = {
      apiVersion: RESULT_API_VERSION,
      state: 'review-required',
      operationId,
      approvalId,
      tabId,
      expiresAt,
      message: `The query waits for the user's review in a tab. Poll operation_get with this operationId about every 15 seconds. It is rejected at ${new Date(expiresAt).toISOString()} if nobody answers.`
    };
    return v2Answer(answer);
  }

  /** The run's answer if it settled within the wait after a review's decision. */
  const afterDecisionOf =
    (answer: QueryReviewContext['operationAnswer']): QueryReviewContext['afterDecision'] =>
    async (outcome, operationId, approvalId, tabId, expiresAt, left) => {
      switch (outcome) {
        case 'approved':
          await settledWithin(operationId, left());
          return answer(operationId, tabId);
        case 'rejected':
          return rejectedAnswer(
            {
              code: REVIEW_REJECTED,
              message:
                approvalBroker.get(approvalId)?.decidedBy === 'system'
                  ? CANCELLED_BY_APP_TEXT
                  : 'The user rejected this query. This is a decision, not a transient failure. Do not retry it. The tab is still open in the app if they want to edit and run it themselves.'
            },
            operationId
          );
        case 'expired':
          return rejectedAnswer(
            {
              code: REVIEW_EXPIRED,
              message:
                'The review expired without an answer and the query was never run. Ask the user before you request it again.'
            },
            operationId
          );
        default:
          return reviewRequired(operationId, approvalId, tabId, expiresAt);
      }
    };

  return { exclusiveSetup, settledWithin, operationAnswer, afterDecisionOf };
}

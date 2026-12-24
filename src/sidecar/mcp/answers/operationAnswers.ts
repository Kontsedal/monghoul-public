import { MCP_RESULT_BUDGET_BYTES, RESULT_API_VERSION } from '@shared/providers/resultEnvelope';
import { z } from 'zod';
import type { MCPToolResult } from '../approval/approvalBroker';

/**
 * The v2 answers of the operation tools: `query_execute`'s four variants, and what `result_get`
 * and `operation_get` answer. Each answer carries its object as `structuredContent` and as compact JSON text
 * (`toolAnswers.ts`), so the result envelope inside it is projected to half of the 1 MiB MCP
 * budget, less a margin for the fields around it: the whole tool answer stays
 * within 1 MiB.
 */
export const ANSWER_RESULT_BUDGET_BYTES = Math.floor((MCP_RESULT_BUDGET_BYTES - 16 * 1024) / 2);

/** What a whole answer may take on the wire: both copies, with the text copy's escaping. */
const ANSWER_WIRE_LIMIT_BYTES = MCP_RESULT_BUDGET_BYTES - 8 * 1024;

/**
 * The bytes an answer takes on the wire: the structured copy as JSON, and the
 * text copy, which is that JSON again inside a JSON string, so every quote and backslash in it
 * is escaped once more. A payload of quotes can triple in the text copy.
 */
export function answerWireBytes(value: Record<string, unknown>): number {
  const json = JSON.stringify(value);
  return Buffer.byteLength(json, 'utf8') + Buffer.byteLength(JSON.stringify(json), 'utf8');
}

/**
 * An answer that carries a projected result, within the wire limit. The first projection takes
 * the even split of the budget; when the escaping makes the answer pass the limit, the result is
 * projected again with the budget scaled down, so whole items are left out and no value is cut.
 * The last try leaves the result out.
 */
export function boundedAnswer(
  build: (budget: number) => Record<string, unknown>
): Record<string, unknown> {
  let budget = ANSWER_RESULT_BUDGET_BYTES;
  for (let attempt = 0; attempt < 4; attempt++) {
    const answer = build(budget);
    const bytes = answerWireBytes(answer);
    if (bytes <= ANSWER_WIRE_LIMIT_BYTES) return answer;
    budget = Math.floor((budget * ANSWER_WIRE_LIMIT_BYTES * 0.9) / bytes);
  }
  return build(0);
}

/** A refusal's code and text. The codes are the provider error codes, or the review's own. */
export interface AnswerError {
  code: string;
  message: string;
  /** Why a statement does not run, as `STATEMENT_NOT_SUPPORTED` names it. */
  reason?: string;
}

/** The user rejected the review, or nobody answered it in time. */
export const REVIEW_REJECTED = 'REVIEW_REJECTED';
export const REVIEW_EXPIRED = 'REVIEW_EXPIRED';
/**
 * To the assistant, for a request Monghoul refused while it waited (`decidedBy: 'system'`). The
 * user did not decide it, so the answer does not say they did.
 */
export const CANCELLED_BY_APP_TEXT =
  'Monghoul cancelled this request while it waited: the tool was switched off, the access scope no longer allows its target, its connection was deleted, or its tab was closed. Nothing ran. Do not retry it. Ask the user if you believe you need it.';
/** Too many requests wait for the user: nothing was queued. */
export const REVIEW_QUEUE_FULL = 'REVIEW_QUEUE_FULL';
/** The run was refused before it started: AI Access, write protection or the provider. */
export const RUN_REFUSED = 'RUN_REFUSED';
/** No operation of this runtime has the ID, and no tab holds its result. */
export const OPERATION_UNKNOWN = 'OPERATION_UNKNOWN';

const projectionSchema = z.strictObject({
  complete: z.boolean(),
  reason: z.literal('output-limit').optional(),
  omittedItems: z.number().int().nonnegative().optional(),
  omittedLogs: z.number().int().nonnegative().optional(),
  // A SQL script over the budget leaves out its kept results.
  omittedResults: z.number().int().nonnegative().optional()
});

/** `ResultEnvelope` (`resultEnvelope.ts`). The native payload is versioned there. */
const resultEnvelopeSchema = z.strictObject({
  apiVersion: z.literal(RESULT_API_VERSION),
  operationId: z.string(),
  providerId: z.string().optional(),
  payloadAvailability: z.enum(['live', 'stored', 'suppressed', 'expired']),
  result: z.record(z.string(), z.unknown()).optional(),
  projection: projectionSchema
});

const errorSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  reason: z.string().optional()
});

/**
 * The review a query answered to: whether the user edited the code
 * before it ran, with the submitted and the executed digests. Present while the review is held,
 * and for a SQL write from its receipt after that, with no `approvalId`.
 */
const reviewSchema = z.strictObject({
  approvalId: z.string().optional(),
  modifiedByUser: z.boolean().optional(),
  submittedDigest: z.string().optional(),
  executedDigest: z.string().optional()
});

/** The `review` field of an operation's answers, from the review the broker still holds. */
export function reviewOf(
  approval:
    | {
        id: string;
        kind: string;
        modifiedByUser?: boolean;
        submittedDigest?: string;
        executedDigest?: string;
      }
    | undefined,
  receipt?: { submittedDigest: string; executedDigest?: string; modifiedByUser: boolean }
): { review: z.infer<typeof reviewSchema> } | Record<string, never> {
  // The broker no longer holds the review: a write's receipt keeps the same three facts.
  if (approval?.kind !== 'query') return receipt === undefined ? {} : { review: { ...receipt } };
  return {
    review: {
      approvalId: approval.id,
      ...(approval.modifiedByUser === undefined ? {} : { modifiedByUser: approval.modifiedByUser }),
      ...(approval.submittedDigest === undefined
        ? {}
        : { submittedDigest: approval.submittedDigest }),
      ...(approval.executedDigest === undefined ? {} : { executedDigest: approval.executedDigest })
    }
  };
}

/**
 * `query_execute`'s answer: one object with a refinement, because the SDK cannot take a union as
 * an output schema. Each state has its required fields.
 */
export const queryExecuteOutputSchema = z
  .strictObject({
    apiVersion: z.literal(RESULT_API_VERSION),
    state: z.enum(['accepted', 'review-required', 'rejected', 'completed']),
    operationId: z.string().optional(),
    tabId: z.string().optional(),
    approvalId: z.string().optional(),
    expiresAt: z.number().optional(),
    outcome: z.enum(['success', 'error', 'cancelled', 'unknown']).optional(),
    result: resultEnvelopeSchema.optional(),
    error: errorSchema.optional(),
    review: reviewSchema.optional(),
    message: z.string().optional()
  })
  .superRefine((answer, ctx) => {
    const need = (field: keyof typeof answer) => {
      if (answer[field] === undefined) {
        ctx.addIssue({ code: 'custom', message: `${answer.state} needs ${field}`, path: [field] });
      }
    };
    if (answer.state === 'accepted') need('operationId');
    if (answer.state === 'review-required') {
      need('operationId');
      need('approvalId');
      need('tabId');
    }
    if (answer.state === 'rejected') need('error');
    if (answer.state === 'completed') {
      need('operationId');
      need('outcome');
      need('result');
    }
  });

export type QueryExecuteAnswer = z.infer<typeof queryExecuteOutputSchema>;

/** `result_get`'s answer: the envelope, or the state of an operation that has no result yet. */
export const resultGetOutputSchema = z.strictObject({
  apiVersion: z.literal(RESULT_API_VERSION),
  operationId: z.string(),
  state: z.enum(['running', 'awaiting-review']).optional(),
  providerId: z.string().optional(),
  payloadAvailability: z.enum(['live', 'stored', 'suppressed', 'expired']).optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  projection: projectionSchema.optional(),
  message: z.string().optional()
});

/** A v2 answer: the object as `structuredContent` and as compact JSON text. */
export function v2Answer(value: Record<string, unknown>, isError = false): MCPToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: value,
    ...(isError ? { isError: true } : {})
  } as MCPToolResult;
}

/**
 * A v2 answer with `fields` set on its object, the error flag kept: `query_explain` puts its
 * `version` on each answer it shares with `query_execute`.
 */
export function withAnswerFields(
  answer: MCPToolResult,
  fields: Record<string, unknown>
): MCPToolResult {
  const value = (answer.structuredContent ?? {}) as Record<string, unknown>;
  return v2Answer({ ...value, ...fields }, answer.isError === true);
}

/** `query_execute`'s `rejected` variant. An error answer: the SDK does not check its shape. */
export function rejectedAnswer(error: AnswerError, operationId?: string): MCPToolResult {
  const answer: QueryExecuteAnswer = {
    apiVersion: RESULT_API_VERSION,
    state: 'rejected',
    ...(operationId === undefined ? {} : { operationId }),
    error
  };
  return v2Answer(answer, true);
}

/** A thrown refusal with a stable code, as an answer error; anything else is rethrown. */
export function codedError(error: unknown): AnswerError {
  const code = error instanceof Error ? (error as Error & { code?: unknown }).code : undefined;
  if (error instanceof Error && typeof code === 'string') {
    const reason = (error as Error & { reason?: unknown }).reason;
    return {
      code,
      message: error.message,
      ...(typeof reason === 'string' ? { reason } : {})
    };
  }
  throw error;
}

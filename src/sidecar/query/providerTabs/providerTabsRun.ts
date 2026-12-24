/**
 * The Run routes of a SQL draft: `execute`, its write review, which issues the token the Run
 * sends, and `countRows`. The script routes are in `providerTabsScript.ts`.
 */

import type { ProviderRunAnswer } from '@shared/providers/providerTab';
import {
  COUNTABLE_COMMANDS,
  NOT_COUNTABLE_TEXT,
  sqlCountText
} from '@shared/providers/sql/sqlCountText';
import {
  ONLY_READS_PAGE_TEXT,
  SQL_MAINTENANCE_MS,
  SQL_PAGE_OFFSET_MAX,
  SQL_RESULT_CAP
} from '@shared/providers/sql/sqlLimits';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { sqlExplainRequestSchema } from '../../providers/sql/run/sqlResultSchema';
import { procedure } from '../../trpc';
import {
  needsWriteReview,
  requireWriteReview,
  reviewBindingOf,
  reviewSchemaOf
} from '../providerWriteReview';
import { runErrorToTRPC, throwUnshownRefusal } from '../runErrors';
import { runResultLimit } from './providerTabsExplain';
import { tabRunPlans } from './providerTabsRunPlan';
import { closeEmpty, SESSION_OPENED_TEXT } from './providerTabsRunSession';
import { sessionError } from './providerTabsSession';
import type { ProviderTabGuards, ProviderTabsDeps } from './providerTabsShared';

const offset = z.number().int().nonnegative();

/** An Explain sent with a window's first row. */
export const EXPLAIN_NO_PAGE_TEXT = 'An Explain shows one plan and does not page.';
export const SHOW_SESSION_PAGE_TEXT =
  'A SHOW in an open transaction does not page. Choose more Rows per fetch.';

/** The run of a tab's saved statement. The offsets are checked against the saved text. */
export const executeInput = z.strictObject({
  tabId: z.string().min(1),
  expectedRequestRevision: z.number().int().positive(),
  selectionStart: offset,
  selectionEnd: offset,
  cursorOffset: offset,
  resultLimit: z.number().int().min(SQL_RESULT_CAP.min).max(SQL_RESULT_CAP.max).optional(),
  /** The window's first row; a read only, never an Explain or a script. */
  rowOffset: z.number().int().min(0).max(SQL_PAGE_OFFSET_MAX).optional(),
  explain: z.boolean().optional(),
  /** The requested Explain, checked by the engine against its list and the server version. */
  explainRequest: sqlExplainRequestSchema.optional(),
  operationId: z.string().min(1).max(200),
  /** The user's review of this write, from `prepareWriteReview`. */
  writeReviewToken: z.string().uuid().optional(),
  /** A run on open: only reads, and only when the profile allows; otherwise the skip refusal. */
  autoRun: z.boolean().optional(),
  /** Manual commit: a write opens the tab's transaction; a read runs outside it. */
  manualCommit: z.boolean().optional()
});

/** What a write's review is asked for: the Run's tab, revision and place. */
export const prepareWriteReviewInput = z.strictObject({
  tabId: z.string().min(1),
  expectedRequestRevision: z.number().int().positive(),
  selectionStart: offset,
  selectionEnd: offset,
  cursorOffset: offset,
  /** The Run's Manual commit, so the review plans the statement as the Run does. */
  manualCommit: z.boolean().optional()
});

/** Count rows of the result's statement: its place and an ID. */
const countRowsInput = z.strictObject({
  tabId: z.string().min(1),
  expectedRequestRevision: z.number().int().positive(),
  selectionStart: offset,
  selectionEnd: offset,
  operationId: z.string().min(1).max(200)
});

export function providerTabRunProcedures(deps: ProviderTabsDeps, guards: ProviderTabGuards) {
  const { refuseWhileWriting, plannedRun, checkedTab, profileOf, plannedTabRun } = tabRunPlans(
    deps,
    guards
  );

  return {
    /** Count the statement's rows as a separate read with no tab. SELECT only, on request. */
    countRows: procedure
      .input(countRowsInput)
      .mutation(async ({ input }): Promise<{ count: string; countedAt: string }> => {
        const { run, tab, source, offsets } = await checkedTab({
          ...input,
          cursorOffset: input.selectionStart
        });
        const read = await plannedRun(run, source, offsets, {
          explain: false,
          parameters: tab.request.parameters,
          writes: false
        });
        if (read.facts.statementClass !== 'read' || !COUNTABLE_COMMANDS.has(read.facts.command)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: NOT_COUNTABLE_TEXT });
        }
        const text = sqlCountText(tab.request.providerId, read.text);
        const counted = await plannedRun(
          run,
          text,
          { selectionStart: 0, selectionEnd: text.length, cursorOffset: 0 },
          { explain: false, parameters: tab.request.parameters, writes: false }
        );
        const profile = await profileOf(run, tab.connectionId);
        const outcome = await run
          .run({
            operationId: input.operationId,
            profile,
            configRevision: profile.target.revision,
            request: { ...tab.request, text: counted.text, parameters: counted.bind ?? [] },
            origin: 'user',
            owner: { kind: 'user' },
            authorization: { kind: 'user' },
            policy: run.policyOf(counted, 'user', undefined, false),
            executionOptions: { resultLimit: 1, timeoutMs: profile.target.config.queryTimeoutMs },
            publication: 'query-result'
          })
          .catch((error: unknown) => runErrorToTRPC(error));
        const result = outcome.result as SqlResult | undefined;
        const cell = result && tabularOf(result)?.rows[0]?.[0];
        if (
          outcome.state === 'rejected' ||
          result?.status !== 'success' ||
          typeof cell !== 'string'
        ) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message:
              outcome.state === 'rejected'
                ? outcome.message
                : (result?.error?.message ?? 'The count did not answer a number.')
          });
        }
        return { count: cell, countedAt: new Date().toISOString() };
      }),

    /** Run the saved statement and answer when it settles. All checks come before registration. */
    execute: procedure
      .input(executeInput)
      .mutation(async ({ input }): Promise<ProviderRunAnswer> => {
        // Only a read pages: an Explain's plan is one answer.
        if (input.rowOffset && input.explain) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: EXPLAIN_NO_PAGE_TEXT });
        }
        const { run, tab, executed, profile, inSession, opens } = await plannedTabRun(input);
        // Only a read pages; refused before a review token is spent.
        if (input.rowOffset && executed.facts.statementClass !== 'read') {
          throw new TRPCError({ code: 'BAD_REQUEST', message: ONLY_READS_PAGE_TEXT });
        }
        if (input.rowOffset && executed.facts.command === 'EXPLAIN') {
          throw new TRPCError({ code: 'BAD_REQUEST', message: EXPLAIN_NO_PAGE_TEXT });
        }
        // PostgreSQL has no cursor over SHOW, and a read in the open transaction pages by one.
        if (
          input.rowOffset &&
          executed.facts.command === 'SHOW' &&
          run.session?.snapshot(tab.id).state === 'open'
        ) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: SHOW_SESSION_PAGE_TEXT });
        }
        // Destructive or protected writes need the review token, consumed here.
        const reviewed = needsWriteReview(executed, profile);
        if (reviewed) {
          try {
            requireWriteReview(
              deps.writeReviews,
              input.writeReviewToken,
              reviewBindingOf(tab, executed, profile)
            );
          } catch (error) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: (error as Error).message,
              cause: error
            });
          }
        }
        // A transaction opened meanwhile would leave this Run outside it: run again.
        if (!inSession && run.session?.active(tab.id)) {
          throw new TRPCError({ code: 'CONFLICT', message: SESSION_OPENED_TEXT });
        }
        // Manual commit's first write opens the tab's transaction, after its review.
        if (opens) {
          try {
            await run.session?.begin(tab.id, profile, tab.request.database);
          } catch (error) {
            // A BEGIN still on the wire is no transaction to join yet.
            if (
              (error as { code?: unknown } | null)?.code === 'SESSION_OPEN' &&
              run.session?.snapshot(tab.id).state !== 'open'
            ) {
              throw new TRPCError({ code: 'CONFLICT', message: SESSION_OPENED_TEXT });
            }
            // A second Run opened it meanwhile: this one joins it.
            if ((error as { code?: unknown } | null)?.code !== 'SESSION_OPEN') sessionError(error);
          }
        }
        const origin = tab.origin === 'mcp' ? 'mcp' : 'user';
        const outcome = await run
          .run({
            operationId: input.operationId,
            tabId: tab.id,
            profile,
            configRevision: profile.target.revision,
            // The values the statement uses, as the plan found them.
            request: { ...tab.request, text: executed.text, parameters: executed.bind ?? [] },
            origin,
            owner: { kind: 'user' },
            authorization: { kind: 'user' },
            policy: {
              ...run.policyOf(executed, origin, tab.requestRevision, reviewed),
              requestedResultLimit: input.resultLimit ?? null,
              ...(input.rowOffset ? { requestedOffset: input.rowOffset } : {}),
              // A statement of the tab's open transaction.
              ...(inSession ? { session: true } : {})
            },
            executionOptions: {
              resultLimit: runResultLimit(
                executed,
                input.resultLimit,
                profile.target.config.resultCap
              ),
              ...(input.rowOffset ? { rowOffset: input.rowOffset } : {}),
              // A command outside a transaction has the maintenance limit.
              timeoutMs: executed.facts.noTransaction
                ? Math.max(SQL_MAINTENANCE_MS, profile.target.config.queryTimeoutMs)
                : profile.target.config.queryTimeoutMs
            },
            publication: 'query-result'
          })
          .catch((error: unknown) => {
            if (opens) closeEmpty(run, tab.id);
            return runErrorToTRPC(error);
          });
        // A refused run leaves no empty transaction holding a place.
        if (opens && outcome.state === 'rejected') closeEmpty(run, tab.id);
        throwUnshownRefusal(outcome);
        return {
          operationId: outcome.operationId,
          status: outcome.state === 'rejected' ? 'rejected' : outcome.status,
          result: outcome.result,
          statement: {
            sourceStartUtf16: executed.sourceStartUtf16,
            sourceEndUtf16: executed.sourceEndUtf16,
            prefixUtf16: executed.prefixUtf16,
            ...(executed.explain ? { explain: executed.explain } : {})
          }
        };
      }),

    /** Plan the write as `execute` does and issue the token for the next Run. Nothing runs. */
    prepareWriteReview: procedure
      .input(prepareWriteReviewInput)
      .mutation(async ({ input }): Promise<SqlWriteReview> => {
        const { run, tab, executed, profile } = await plannedTabRun(input);
        if (!needsWriteReview(executed, profile) || !deps.writeReviews) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'This statement needs no review.' });
        }
        refuseWhileWriting(tab.id);
        const { token, expiresAt } = deps.writeReviews.prepare(
          reviewBindingOf(tab, executed, profile)
        );
        const reasons = run.reasons(executed);
        return {
          token,
          expiresAt,
          text: executed.text,
          // The values the write binds: the confirm shows them under the text.
          parameters: (executed.bind ?? []).map((parameter) => ({
            name: parameter.name ?? '',
            text: parameter.text
          })),
          command: executed.facts.command,
          statementClass: executed.facts.statementClass === 'ddl' ? 'ddl' : 'dml',
          // The engine's reason codes and their labels; the window shows the labels.
          reasons: reasons.map((reason) => reason.code),
          reasonLabels: reasons.map((reason) => reason.label),
          writeProtected: profile.writeProtection,
          connectionName: profile.name,
          database: tab.request.database,
          // The statement's target, not the draft's schema.
          schema: reviewSchemaOf(run, [executed], tab.request.schema)
        };
      })
  };
}

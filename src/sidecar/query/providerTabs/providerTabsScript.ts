/** The script routes of a SQL draft: `executeScript` and its review, which issues the token. */

import type { ProviderRunAnswer } from '@shared/providers/providerTab';
import { SQL_SCRIPT_MAX_MS } from '@shared/providers/sql/sqlScript';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { procedure } from '../../trpc';
import { requireWriteReview, reviewBindingOf, reviewSchemaOf } from '../providerWriteReview';
import { runErrorToTRPC, throwUnshownRefusal } from '../runErrors';
import { executeInput, prepareWriteReviewInput } from './providerTabsRun';
import { tabRunPlans } from './providerTabsRunPlan';
import { closeEmpty, SESSION_OPENED_TEXT } from './providerTabsRunSession';
import { scriptReviewPlan, scriptSubjectOf } from './providerTabsScriptReview';
import { sessionError } from './providerTabsSession';
import type { ProviderTabGuards, ProviderTabsDeps } from './providerTabsShared';

/** A tab script's input, with no Explain, paging or run on open. */
const executeScriptInput = executeInput
  .omit({ explain: true, explainRequest: true, autoRun: true, rowOffset: true })
  .extend({
    /** After a statement fails: stop (the default), or run the next ones. */
    onError: z.enum(['stop', 'continue']).optional(),
    /** Run in the tab's Manual-commit transaction, committed only by the user. */
    session: z.boolean().optional()
  });

/** What a script's review is asked for: a write's, and whether it runs in the tab's transaction. */
const prepareScriptReviewInput = prepareWriteReviewInput.omit({ manualCommit: true }).extend({
  session: z.boolean().optional()
});

export function providerTabScriptProcedures(deps: ProviderTabsDeps, guards: ProviderTabGuards) {
  const { refuseWhileWriting, plannedTabScript } = tabRunPlans(deps, guards);

  return {
    executeScript: procedure
      .input(executeScriptInput)
      .mutation(async ({ input }): Promise<ProviderRunAnswer> => {
        const { run, runScript, tab, source, script, profile, reviewed, inSession, opens } =
          await plannedTabScript(input);
        const reviewPlan = scriptReviewPlan(source, script);
        if (reviewed) {
          try {
            requireWriteReview(deps.writeReviews, input.writeReviewToken, {
              ...reviewBindingOf(tab, reviewPlan, profile),
              subject: scriptSubjectOf(input)
            });
          } catch (error) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: (error as Error).message,
              cause: error
            });
          }
        }
        if (!inSession && run.session?.active(tab.id)) {
          throw new TRPCError({ code: 'CONFLICT', message: SESSION_OPENED_TEXT });
        }
        // A script in Manual commit that writes opens the tab's transaction first.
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
            if ((error as { code?: unknown } | null)?.code !== 'SESSION_OPEN') sessionError(error);
          }
        }
        const origin = tab.origin === 'mcp' ? 'mcp' : 'user';
        const stepTimeoutMs = profile.target.config.queryTimeoutMs;
        const outcome = await runScript({
          operationId: input.operationId,
          tabId: tab.id,
          profile: profile as typeof profile & { storeResultDocs: 'on' | 'off' },
          configRevision: profile.target.revision,
          request: {
            ...tab.request,
            kind: 'script',
            text: reviewPlan.text
          },
          origin,
          owner: { kind: 'user' },
          authorization: { kind: 'user' },
          policy: {
            steps: script.steps.map((plan) => ({
              plan,
              policy: run.policyOf(plan, origin, tab.requestRevision, reviewed)
            })),
            // In the tab's transaction a script stops at its first error, as one transaction does.
            onError: inSession ? 'stop' : (input.onError ?? 'stop'),
            ...(inSession ? { inSession: true as const } : {}),
            logOrigin: origin,
            statementClass: reviewPlan.facts.statementClass,
            destructive: reviewPlan.facts.destructive,
            reviewed,
            requestRevision: tab.requestRevision,
            requestedResultLimit: input.resultLimit ?? null,
            stepTimeoutMs,
            sourceStartUtf16: script.sourceStartUtf16,
            sourceEndUtf16: script.sourceEndUtf16
          },
          executionOptions: {
            resultLimit: input.resultLimit ?? profile.target.config.resultCap,
            // A no-transaction command gets the script-wide limit.
            timeoutMs: script.steps.some((step) => step.facts.noTransaction)
              ? SQL_SCRIPT_MAX_MS
              : Math.max(
                  stepTimeoutMs,
                  Math.min(SQL_SCRIPT_MAX_MS, stepTimeoutMs * script.steps.length)
                )
          },
          publication: 'query-result'
        }).catch((error: unknown) => {
          if (opens) closeEmpty(run, tab.id);
          return runErrorToTRPC(error);
        });
        if (opens && outcome.state === 'rejected') closeEmpty(run, tab.id);
        throwUnshownRefusal(outcome);
        return {
          operationId: outcome.operationId,
          status: outcome.state === 'rejected' ? 'rejected' : outcome.status,
          result: outcome.result,
          statement: {
            sourceStartUtf16: script.sourceStartUtf16,
            sourceEndUtf16: script.sourceEndUtf16,
            prefixUtf16: 0
          }
        };
      }),

    /** The script's review token, with every statement's text, values and reasons. Nothing runs. */
    prepareScriptReview: procedure
      .input(prepareScriptReviewInput)
      .mutation(async ({ input }): Promise<SqlWriteReview> => {
        const { run, tab, source, script, profile, reviewed, inSession } =
          await plannedTabScript(input);
        if (!reviewed || !deps.writeReviews) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'This script needs no review.' });
        }
        refuseWhileWriting(tab.id);
        const reviewPlan = scriptReviewPlan(source, script);
        const { token, expiresAt } = deps.writeReviews.prepare({
          ...reviewBindingOf(tab, reviewPlan, profile),
          subject: scriptSubjectOf(input)
        });
        const reasons = new Map<string, string>();
        const values = new Map<string, string | null>();
        for (const step of script.steps) {
          for (const reason of run.reasons(step)) reasons.set(reason.code, reason.label);
          for (const parameter of step.bind ?? []) values.set(parameter.name ?? '', parameter.text);
        }
        const writes = script.steps.filter((step) => step.facts.statementClass !== 'read');
        return {
          token,
          expiresAt,
          text: reviewPlan.text,
          parameters: [...values].map(([name, text]) => ({ name, text })),
          command: 'SCRIPT',
          statementClass: reviewPlan.facts.statementClass === 'ddl' ? 'ddl' : 'dml',
          reasons: [...reasons.keys()],
          reasonLabels: [...reasons.values()],
          writeProtected: profile.writeProtection,
          connectionName: profile.name,
          database: tab.request.database,
          // The targets of the statements that write.
          schema: reviewSchemaOf(run, writes, tab.request.schema),
          script: {
            statements: script.steps.length,
            writes: writes.length,
            // Only when the script runs in the tab's transaction.
            ...(inSession ? { session: true } : {})
          }
        };
      })
  };
}

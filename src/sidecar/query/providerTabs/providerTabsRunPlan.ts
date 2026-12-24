/**
 * What a Run of a tab and its write review share: the checks of the saved tab, the plan, and the
 * profile. A plan runs nothing.
 */

import { AUTO_RUN_SKIPPED_TEXT } from '@shared/providers/providerTab';
import { TRPCError } from '@trpc/server';
import type z from 'zod';
import {
  SqlSelectionError,
  StaleProfileRevisionError,
  StaleRequestRevisionError,
  StatementNotSupportedError,
  WRITE_BUSY_TEXT
} from '../../providers/providerUnavailable';
import type {
  SqlProviderAdapter,
  SqlRun,
  SqlRunPlan,
  SqlScriptPlan,
  SqlSourceOffsets
} from '../../providers/sql/run/sqlProviders';
import type { sqlExplainRequestSchema } from '../../providers/sql/run/sqlResultSchema';
import { UNDER_REVIEW_TEXT } from '../previewProcedures';
import { needsWriteReview } from '../providerWriteReview';
import { refuseUnrunExplain } from './providerTabsExplain';
import { NO_SESSION_FOR_ASSISTANT_TEXT } from './providerTabsSession';
import { noRun, type ProviderTabGuards, type ProviderTabsDeps } from './providerTabsShared';

/** The refusal of Run all while the tab's transaction is open. */
export const SCRIPT_IN_SESSION_TEXT =
  "Run all commits on its own: commit or roll back the tab's open transaction first.";

/** A read, or a no-transaction command, which runs alone while no transaction is open. */
const opensNoSession = (plan: SqlRunPlan) =>
  plan.facts.noTransaction === true ||
  (plan.facts.statementClass === 'read' &&
    plan.facts.command !== 'SET' &&
    plan.facts.command !== 'RESET');

/** The refusal of a Run script on an engine that runs no script. */
export const SCRIPT_NOT_AVAILABLE_TEXT = 'This database type runs one statement at a time.';

/** The refusal of a run on open that does not run: it runs and registers nothing. */
const autoRunSkipped = () =>
  new TRPCError({ code: 'PRECONDITION_FAILED', message: AUTO_RUN_SKIPPED_TEXT });

export function tabRunPlans(deps: ProviderTabsDeps, guards: ProviderTabGuards) {
  /** A review is refused while a write runs: the Run after it would fail and spend the token. */
  function refuseWhileWriting(tabId: string): void {
    if (deps.writeRunning?.(tabId)) {
      throw new TRPCError({ code: 'FORBIDDEN', message: WRITE_BUSY_TEXT });
    }
  }

  /** Plan with MCP's validator: a refusal is BAD_REQUEST, a missing parser PRECONDITION_FAILED. */
  async function plannedRun(
    run: SqlRun,
    source: string,
    offsets: SqlSourceOffsets,
    options: Parameters<SqlRun['plan']>[2]
  ): Promise<SqlRunPlan> {
    try {
      return await guards.parsed(() => run.plan(source, offsets, options));
    } catch (error) {
      if (error instanceof SqlSelectionError || error instanceof StatementNotSupportedError) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
      }
      throw error;
    }
  }

  async function checkedTab(input: {
    tabId: string;
    expectedRequestRevision: number;
    selectionStart: number;
    selectionEnd: number;
    cursorOffset: number;
  }) {
    const { tab, adapter } = await guards.writableTab(input.tabId);
    const run = (adapter as SqlProviderAdapter).run ?? noRun(adapter as SqlProviderAdapter);
    // A query under review runs only through its claim.
    if (deps.approvalBroker?.findByTabId(tab.id)?.status === 'pending') {
      throw new TRPCError({ code: 'FORBIDDEN', message: UNDER_REVIEW_TEXT });
    }
    if (tab.requestRevision !== input.expectedRequestRevision) {
      const cause = new StaleRequestRevisionError(tab.id, tab.requestRevision);
      throw new TRPCError({ code: 'CONFLICT', message: cause.message, cause });
    }
    const source = tab.request.text;
    const offsets = {
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd,
      cursorOffset: input.cursorOffset
    };
    if (
      Math.max(offsets.selectionStart, offsets.selectionEnd, offsets.cursorOffset) > source.length
    ) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'The offsets must be inside the saved text'
      });
    }
    return { run, tab, source, offsets };
  }

  /** The saved profile with its password; a profile that changed while it was read is CONFLICT. */
  async function profileOf(run: SqlRun, connectionId: string) {
    // A profile that needs its password typed answers the PASSWORD_REQUIRED signal.
    return run.profile(connectionId).catch((error: unknown) => {
      // The profile changed while it was read.
      if (error instanceof StaleProfileRevisionError) {
        throw new TRPCError({ code: 'CONFLICT', message: error.message, cause: error });
      }
      throw error;
    });
  }

  /** The checks, the plan (writes pass) and the profile a draft's Run and its review share. */
  async function plannedTabRun(input: {
    tabId: string;
    expectedRequestRevision: number;
    selectionStart: number;
    selectionEnd: number;
    cursorOffset: number;
    explain?: boolean;
    explainRequest?: z.infer<typeof sqlExplainRequestSchema>;
    autoRun?: boolean;
    manualCommit?: boolean;
  }) {
    const { run, tab, source, offsets } = await checkedTab(input);
    // The tab's open transaction takes the user's Run; a run on open stays outside it.
    const open = input.autoRun !== true && run.session?.snapshot(tab.id).state === 'open';
    // An assistant's draft has no transaction, so Manual commit does not apply to it.
    if (input.manualCommit === true && run.session !== undefined && tab.origin === 'mcp') {
      throw new TRPCError({ code: 'FORBIDDEN', message: NO_SESSION_FOR_ASSISTANT_TEXT });
    }
    // The sidecar keeps the tab's mode too: a window that lost it still runs in Manual commit.
    const manualMode = input.manualCommit === true || run.session?.snapshot(tab.id).manual === true;
    const manual =
      !open &&
      manualMode &&
      input.autoRun !== true &&
      input.explain !== true &&
      run.session !== undefined;
    const inSession = open || manual;
    // A run on open reads only; the executor checks the profile again.
    const executed = await plannedRun(run, source, offsets, {
      explain: input.explain === true,
      ...(input.explain === true && input.explainRequest ? { request: input.explainRequest } : {}),
      parameters: tab.request.parameters,
      writes: input.autoRun !== true,
      // The user's own draft runs DO and CALL, with the review they always ask.
      opaqueCode: input.autoRun !== true,
      // And the commands outside a transaction; a run on open reads only.
      ...(input.autoRun === true ? {} : { maintenance: 'all' as const }),
      ...(inSession ? { session: { schema: tab.request.schema, open } } : {})
    }).catch((error: unknown) => {
      if (input.autoRun === true && error instanceof TRPCError && error.code === 'BAD_REQUEST') {
        throw autoRunSkipped();
      }
      throw error;
    });
    const profile = await profileOf(run, tab.connectionId);
    // The profile's run on open is read now, so a change in another window counts.
    if (input.autoRun === true && profile.target.config.autoRunOnOpen === false) {
      throw autoRunSkipped();
    }
    await refuseUnrunExplain(run, tab.connectionId, executed);
    // A plain read in Manual commit with none open runs on its own, READ ONLY.
    const opens = manual && !opensNoSession(executed);
    return { run, tab, executed, profile, inSession: open || opens, opens };
  }

  /** Shared by a script and its review; scripts never run on open, and MCP has none. */
  async function plannedTabScript(
    input: Parameters<typeof checkedTab>[0] & { onError?: string; session?: boolean }
  ) {
    const { run, tab, source, offsets } = await checkedTab(input);
    const { planScript, runScript } = run;
    const open = run.session?.snapshot(tab.id).state === 'open';
    // Manual commit: the script joins the tab's transaction. An assistant's draft has none.
    if (input.session === true && run.session !== undefined && tab.origin === 'mcp') {
      throw new TRPCError({ code: 'FORBIDDEN', message: NO_SESSION_FOR_ASSISTANT_TEXT });
    }
    const manual =
      run.session !== undefined &&
      (input.session === true || run.session.snapshot(tab.id).manual === true);
    // A script in Auto-commit commits on its own, so it does not run in the open transaction.
    if (open && !manual) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: SCRIPT_IN_SESSION_TEXT });
    }
    if (!planScript || !runScript) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: SCRIPT_NOT_AVAILABLE_TEXT });
    }
    const planned = (transaction: boolean) =>
      guards.parsed(() =>
        planScript(source, offsets, {
          parameters: tab.request.parameters,
          writes: true,
          // A script in the tab's transaction plans as one in one transaction: SET LOCAL lasts.
          transaction,
          schema: tab.request.schema,
          // The user's own draft may run DO, CALL and no-transaction commands, with review.
          opaqueCode: true,
          maintenance: 'all'
        })
      );
    let script: SqlScriptPlan;
    try {
      script = await planned(manual).catch(async (error: unknown) => {
        // With no open transaction only a writing script opens one.
        if (
          !manual ||
          open ||
          !(error instanceof StatementNotSupportedError) ||
          error.reason !== 'maintenance'
        ) {
          throw error;
        }
        const alone = await planned(false).catch(() => undefined);
        if (alone === undefined || !alone.steps.every(opensNoSession)) throw error;
        return alone;
      });
    } catch (error) {
      if (error instanceof SqlSelectionError || error instanceof StatementNotSupportedError) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
      }
      throw error;
    }
    const profile = await profileOf(run, tab.connectionId);
    // One review for the whole script: one of its writes needs it.
    const reviewed = script.steps.some((step) => needsWriteReview(step, profile));
    // A script of plain reads runs on its own; one that writes opens the transaction.
    const inSession = open || (manual && !script.steps.every(opensNoSession));
    const opens = inSession && !open;
    return { run, runScript, tab, source, script, profile, reviewed, inSession, opens };
  }

  return { refuseWhileWriting, plannedRun, checkedTab, profileOf, plannedTabRun, plannedTabScript };
}

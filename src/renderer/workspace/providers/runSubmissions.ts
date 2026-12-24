/**
 * A window's Run action, for every Run of a query tab and SQL draft. Start and complete events feed
 * it, so a run from another window or an assistant shows and stops the same way. Nothing re-sends.
 */

import { computed, signal } from '@kontsedal/olas-core';
import { failureDetail } from '@renderer/data/mutations';
import { AUTO_RUN_SKIPPED_TEXT } from '@shared/providers/providerTab';
import type { SqlScriptOnError } from '@shared/providers/sql/sqlScript';
import { confirmWrite, selectionOf } from './mongodbRunScope';
import { refusedPasswordText } from './passwordRefusal';
import { prepareRedis } from './redis/redisRunPrepare';
import type {
  Prepared,
  RunEnv,
  RunOptions,
  RunOutcome,
  RunPlacement,
  RunRequest,
  RunSubmissions,
  RunUnit
} from './runSubmissions.types';
import {
  failedText,
  notRunText,
  SCRIPT_NOT_RUN_TEXT,
  STOP_FAILED_TEXT,
  UNAVAILABLE
} from './runWords';
import { prepareSql, type SqlRunState } from './sql/sqlRunPrepare';

export type {
  ExecuteVars,
  ProviderExecuteVars,
  RunConnection,
  RunEnv,
  RunOptions,
  RunOutcome,
  RunPlacement,
  RunRequest,
  RunSubmissions,
  ScriptExecuteVars,
  WriteReviewVars
} from './runSubmissions.types';
export { UNAVAILABLE } from './runWords';

interface Submission {
  tabId: string;
  /** A run started elsewhere and seen only through its events. */
  seen: boolean;
  /** A run of this window whose reply never arrived. */
  lost: boolean;
  stopping: boolean;
}

/** The key of a run seen with no operation ID: it cannot be stopped, only shown. */
const unnamed = (tabId: string) => `unnamed:${tabId}`;

/** The fetch failed with no answer, so the sidecar may still have taken the run. */
export function isLostReply(error: unknown): boolean {
  const e = error as { name?: string; data?: unknown; cause?: unknown } | null;
  return e?.name === 'TRPCClientError' && !e.data && e.cause instanceof TypeError;
}

/** UNAUTHORIZED with message `PASSWORD_REQUIRED`, as `catalogErrorCode` reads it. */
function isPasswordRequired(error: unknown): boolean {
  return error instanceof Error && error.message.includes('PASSWORD_REQUIRED');
}

/** A reviewed send whose review no longer holds, such as for new reasons. */
function isReviewInvalid(error: unknown): boolean {
  return (error as { data?: { reason?: unknown } } | null)?.data?.reason === 'write-review-invalid';
}

/** A Redis command that holds a log's hidden-part marks. */
function isHiddenParts(error: unknown): boolean {
  return (error as { data?: { reason?: unknown } } | null)?.data?.reason === 'hidden-parts';
}

/** A SQL write the sidecar runs only with the user's review. */
function isReviewRequired(error: unknown): boolean {
  return (
    (error as { data?: { reason?: unknown } } | null)?.data?.reason === 'write-review-required'
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unknown error';
}

export function createRunSubmissions(env: RunEnv, options: RunOptions = {}): RunSubmissions {
  /** Each tab's check before a run (`guard`). */
  const guards = new Map<string, (request: RunRequest) => boolean>();
  const lostReplyCheckMs = options.lostReplyCheckMs ?? 2000;
  const now = options.now ?? Date.now;
  /** In start order, so the last live one of a tab is its newest. */
  const submissions = signal<ReadonlyMap<string, Submission>>(new Map());
  const placed = signal<ReadonlyMap<string, RunPlacement>>(new Map());
  const scriptOnError = signal<ReadonlyMap<string, SqlScriptOnError>>(new Map());
  const manualCommit = signal<ReadonlySet<string>>(new Set());
  /** Each tab's newest send of this window: only its answer places the statement. */
  const newestSend = new Map<string, string>();
  /** Each console's reviews that read the keys or wait on a confirm, one per flow. */
  const reviews = new Map<string, Set<AbortController>>();
  const reviewingTabs = signal<ReadonlySet<string>>(new Set());
  const showReviews = () => reviewingTabs.set(new Set(reviews.keys()));

  const isNewestSend = (tabId: string, operationId: string) =>
    newestSend.get(tabId) === operationId;
  const place = (tabId: string, placement: RunPlacement) =>
    placed.update((prev) => new Map(prev).set(tabId, placement));
  /** What a SQL draft's Run reads of this state (`sql/sqlRunPrepare.ts`). */
  const sqlState: SqlRunState = {
    manualCommit: (tabId) => manualCommit.peek().has(tabId),
    scriptOnError: (tabId) => scriptOnError.peek().get(tabId),
    isNewestSend,
    place,
    now
  };

  const edit = (change: (next: Map<string, Submission>) => void) =>
    submissions.update((prev) => {
      const next = new Map(prev);
      change(next);
      return next;
    });
  const end = (operationId: string) =>
    edit((next) => {
      next.delete(operationId);
    });

  const running = computed(() => {
    const out = new Map<string, string>();
    for (const [operationId, s] of submissions.value) {
      if (s.stopping) out.delete(s.tabId);
      else {
        out.delete(s.tabId);
        out.set(s.tabId, operationId);
      }
    }
    return out as ReadonlyMap<string, string>;
  });
  const stopping = computed(() => {
    const out = new Set<string>();
    for (const s of submissions.value.values()) if (s.stopping) out.add(s.tabId);
    return out as ReadonlySet<string>;
  });

  /**
   * A lost-reply run ends when the sidecar no longer runs it, its completion arrives, or Stop finds
   * nothing.
   */
  function watchLost(operationId: string): void {
    setTimeout(async () => {
      if (!submissions.peek().has(operationId)) return;
      let ids: ReadonlySet<string>;
      try {
        ids = await env.runningOperations();
      } catch {
        watchLost(operationId);
        return;
      }
      if (ids.has(operationId)) watchLost(operationId);
      else end(operationId);
    }, lostReplyCheckMs);
  }

  /** The record, the flush and the confirm; `null` when the Run stops with nothing to say. */
  async function prepare(
    tabId: string,
    request: RunRequest,
    said: { unit: RunUnit }
  ): Promise<Prepared | null> {
    const tab = await env.record(tabId);
    if (tab?.type === 'provider-query') return prepareSql(tab, request, env, sqlState);
    // A Redis console: its own arm, with the guard, Stop and the lost reply of this action.
    if (tab?.type === 'redis') {
      said.unit = 'command';
      return prepareRedis(
        tab,
        request,
        env,
        (placement) => {
          if (isNewestSend(tab.id, placement.operationId)) place(tab.id, placement);
        },
        now
      );
    }
    if (!tab?.connectionId || !tab.dbName) return null;
    // A tab whose profile is gone does not run, from the toolbar or a key.
    const connection = await env.connection(tab.connectionId);
    if (!connection) throw new Error(UNAVAILABLE);
    await env.lanes.flush(tabId);
    // After the flush the stored code is the editor's text, so the confirm shows what runs.
    const code = env.code(tabId) ?? tab.code;
    const selection = selectionOf(env, tab, request, code);
    let confirmedWrite: { digest: string } | undefined;
    if (request.origin !== 'autoRun') {
      const answer = await confirmWrite(env, connection, tab, selection?.text ?? code);
      if (answer === null) return null;
      confirmedWrite = answer;
    }
    return {
      send: (operationId) =>
        env.execute({
          id: tabId,
          operationId,
          ...(request.resultLimit !== undefined ? { resultLimit: request.resultLimit } : {}),
          ...(confirmedWrite ? { confirmedWrite } : {}),
          ...(request.origin ? { origin: request.origin } : {}),
          ...(selection ? { selection } : {})
        })
    };
  }

  /** Record a submission under a new id and send; a password refusal asks once and resends. */
  async function submit(
    tabId: string,
    prepared: Prepared,
    mayAsk: boolean,
    discardEdits?: () => void
  ): Promise<RunOutcome> {
    const operationId = crypto.randomUUID();
    newestSend.set(tabId, operationId);
    edit((next) => {
      next.set(operationId, { tabId, seen: false, lost: false, stopping: false });
    });
    try {
      const answer = await prepared.send(operationId);
      end(operationId);
      discardEdits?.();
      prepared.answered?.(operationId, answer);
      return 'ran';
    } catch (error) {
      // A lost reply ends by its id, never by a resend.
      if (isLostReply(error)) {
        // The run may have started: the edits it was asked to discard go.
        discardEdits?.();
        edit((next) => {
          const s = next.get(operationId);
          if (s) next.set(operationId, { ...s, lost: true });
        });
        watchLost(operationId);
        return 'ran';
      }
      end(operationId);
      // A run on open stays quiet for its fixed refusal and a password prompt.
      if (
        prepared.quiet &&
        (messageOf(error) === AUTO_RUN_SKIPPED_TEXT || isPasswordRequired(error))
      ) {
        return 'notRun';
      }
      if (mayAsk && prepared.askPassword && isPasswordRequired(error)) {
        return (await prepared.askPassword(refusedPasswordText(error)))
          ? submit(tabId, prepared, false, discardEdits)
          : 'notRun';
      }
      // A reviewed send whose reasons changed asks once more.
      const ask = isReviewRequired(error)
        ? prepared.review
        : isReviewInvalid(error)
          ? prepared.reviewAgain
          : undefined;
      if (ask) {
        const reviewed = await whileReviewing(tabId, prepared.unit, ask);
        return reviewed ? submit(tabId, reviewed, mayAsk, discardEdits) : 'notRun';
      }
      if (prepared.sendHidden && isHiddenParts(error)) {
        const asIs = await prepared.sendHidden();
        return asIs ? submit(tabId, asIs, mayAsk, discardEdits) : 'notRun';
      }
      if (prepared.script) env.toastError(SCRIPT_NOT_RUN_TEXT, messageOf(error));
      else {
        const said = failedText(prepared.unit ?? 'query');
        env.toastError(said, failureDetail(error, said));
      }
      return 'refused';
    }
  }

  /** A console shows `reviewing` during the review, refusing a second Run; Stop sends nothing. */
  async function whileReviewing(
    tabId: string,
    unit: RunUnit | undefined,
    ask: (signal: AbortSignal) => Promise<Prepared | null>
  ): Promise<Prepared | null> {
    const flow = new AbortController();
    if (unit !== 'command') return ask(flow.signal);
    const flows = reviews.get(tabId) ?? new Set<AbortController>();
    flows.add(flow);
    reviews.set(tabId, flows);
    showReviews();
    try {
      const reviewed = await ask(flow.signal);
      return flow.signal.aborted ? null : reviewed;
    } finally {
      flows.delete(flow);
      if (flows.size === 0 && reviews.get(tabId) === flows) reviews.delete(tabId);
      showReviews();
    }
  }

  return {
    running,
    stopping,
    reviewing: reviewingTabs,
    placed,
    scriptOnError,

    setScriptOnError(tabId, onError) {
      scriptOnError.update((prev) => new Map(prev).set(tabId, onError));
    },

    manualCommit,

    setManualCommit(tabId, on) {
      manualCommit.update((prev) => {
        const next = new Set(prev);
        if (on) next.add(tabId);
        else next.delete(tabId);
        return next;
      });
    },

    guard(tabId, check) {
      guards.set(tabId, check);
      return () => {
        if (guards.get(tabId) === check) guards.delete(tabId);
      };
    },

    /**
     * Wait for the save lane, ask the protection confirm and send its digest, then `tab.execute`.
     * Never rejects: a failure before the send toasts "The query was not run".
     */
    async execute(tabId, request = {}) {
      // A Run whose review reads the keys or waits on its confirm: no second flow.
      if (reviews.has(tabId)) return 'notRun';
      // The tab's own check first (such as a query parameter with no value): nothing is sent.
      if (request.origin !== 'autoRun' && guards.get(tabId)?.(request)) return 'notRun';
      let prepared: Prepared | null;
      const said: { unit: RunUnit } = { unit: 'query' };
      try {
        prepared = await prepare(tabId, request, said);
      } catch (error) {
        env.toastError(notRunText(said.unit), messageOf(error));
        return 'notRun';
      }
      if (prepared === null) return 'notRun';
      // Grid edits are asked last, so a Cancel keeps the draft.
      let discardEdits: (() => void) | undefined;
      if (!request.keepDraft && env.beforeRun) {
        const answer = await env.beforeRun(tabId);
        if (answer === false) return 'notRun';
        if (typeof answer === 'function') discardEdits = answer;
      }
      return submit(tabId, prepared, true, discardEdits);
    },

    stop(tabId) {
      // A review in progress ends: no confirm opens after it, and nothing is sent.
      for (const flow of reviews.get(tabId) ?? []) flow.abort();
      // A run the tab knows only by its stored mark: adopt it, so Stop reaches it.
      const marked = running.peek().has(tabId) ? undefined : env.markedRun(tabId);
      if (marked !== undefined && !submissions.peek().has(marked)) {
        edit((next) => {
          next.set(marked, { tabId, seen: true, lost: true, stopping: false });
        });
        watchLost(marked);
      }
      const operationId = running.peek().get(tabId);
      if (!operationId || operationId === unnamed(tabId)) return;
      edit((next) => {
        const s = next.get(operationId);
        if (s) next.set(operationId, { ...s, stopping: true });
      });
      env.stop({ operationId }).then(
        (answer) => {
          // Others' runs, lost ones, and runs the sidecar no longer has end here.
          const s = submissions.peek().get(operationId);
          const stopped = (answer as { stopped?: boolean } | null)?.stopped;
          if (s && (s.seen || s.lost || stopped === false)) end(operationId);
        },
        (error) => {
          edit((next) => {
            const s = next.get(operationId);
            if (s) next.set(operationId, { ...s, stopping: false });
          });
          env.toastError(STOP_FAILED_TEXT, failureDetail(error, STOP_FAILED_TEXT));
        }
      );
    },

    started(tabId, operationId) {
      const key = operationId ?? unnamed(tabId);
      let added = false;
      edit((next) => {
        // A named start supersedes older runs, which get no completion.
        if (operationId !== undefined) {
          for (const [k, s] of next) {
            if (k !== key && s.tabId === tabId && (s.seen || s.lost)) next.delete(k);
          }
        }
        if (!next.has(key)) {
          next.set(key, { tabId, seen: true, lost: false, stopping: false });
          added = true;
        }
      });
      // A completion lost in an SSE gap is caught by the operations list.
      if (operationId !== undefined && added) watchLost(key);
    },

    adopt(tabId, operationId) {
      if (submissions.peek().has(operationId)) return;
      edit((next) => {
        next.set(operationId, { tabId, seen: true, lost: true, stopping: false });
      });
      watchLost(operationId);
    },

    completed(tabId, operationId) {
      // A named completion ends only that run.
      if (operationId !== undefined) {
        if (submissions.peek().has(operationId)) end(operationId);
        return;
      }
      // An unnamed completion ends every event-only run of the tab.
      edit((next) => {
        for (const [key, s] of next) if (s.tabId === tabId && s.seen) next.delete(key);
      });
    }
  };
}

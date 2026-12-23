/**
 * A SQL draft's Run: the Run action's arm for a `provider-query` tab, beside the Redis console's
 * (`redis/redisRunPrepare.ts`). It says what one Run sends, and how a write's review goes.
 */
import { failureDetail } from '@renderer/data/mutations';
import type { SqlOffsets } from '@renderer/platform/services/platform';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import type { SqlScriptOnError } from '@shared/providers/sql/sqlScript';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';
import { SEVERAL_SELECTIONS_TEXT } from '@shared/query/querySelection';
import {
  type Prepared,
  REVIEW_MARGIN_MS,
  type RunEnv,
  type RunPlacement,
  type RunRequest,
  type ScriptExecuteVars,
  type WriteReviewVars
} from '../runSubmissions.types';
import { failedText, QUERY_CHANGED, STILL_SAVING, UNAVAILABLE } from '../runWords';
import { explainPrefixOf, sqlClientAdapterOf } from './sqlClientAdapters';
import { sqlWriteConfirm } from './sqlWriteConfirm';

/** What the arm reads and sends through the Run action's env. */
export type SqlRunEnv = Pick<
  RunEnv,
  | 'lanes'
  | 'code'
  | 'providerProfile'
  | 'askPassword'
  | 'sqlOffsets'
  | 'explainChoice'
  | 'onCaretRun'
  | 'executeProvider'
  | 'executeScript'
  | 'prepareWriteReview'
  | 'prepareScriptReview'
  | 'confirm'
  | 'toastError'
>;

/** What the arm reads of the window's Run action, which owns the state. */
export interface SqlRunState {
  manualCommit(tabId: string): boolean;
  scriptOnError(tabId: string): SqlScriptOnError | undefined;
  /** Only the answer of a tab's newest send places the statement. */
  isNewestSend(tabId: string, operationId: string): boolean;
  place(tabId: string, placement: RunPlacement): void;
  now(): number;
}

/** A script takes the selection or the whole text; other Runs take selection and caret. */
function scriptOffsets(
  request: RunRequest,
  offsets: SqlOffsets | undefined,
  length: number
): SqlOffsets {
  const at = offsets ?? { selectionStart: 0, selectionEnd: 0, cursorOffset: 0 };
  if (!request.script || at.selectionStart !== at.selectionEnd) return at;
  return { selectionStart: 0, selectionEnd: length, cursorOffset: 0 };
}

/** How many flushes a draft's Run tries before it stops with `STILL_SAVING`. */
const FLUSH_TRIES = 3;

/** Two reviews of one Run show the same facts: every field but the token and its end. */
function sameFacts(a: SqlWriteReview, b: SqlWriteReview): boolean {
  const { token: _a, expiresAt: _aEnd, ...left } = a;
  const { token: _b, expiresAt: _bEnd, ...right } = b;
  return JSON.stringify(left) === JSON.stringify(right);
}

/** An offset inside a text of `length` UTF-16 units. */
const within = (value: number, length: number) => Math.max(0, Math.min(value, length));

/**
 * A SQL draft's Run: profile, password, flush, then revision, text and offsets read in one turn.
 * A password or review refusal registered nothing, so the Run asks and resends with a new id.
 */
export async function prepareSql(
  tab: ProviderQueryTab,
  request: RunRequest,
  env: SqlRunEnv,
  runs: SqlRunState
): Promise<Prepared | null> {
  if (tab.unavailable) return null;
  // A move this window has not saved yet names the connection the run goes to.
  const profile = await env.providerProfile(env.lanes.requestMove(tab.id) ?? tab.connectionId);
  if (!profile || profile.availability === 'unsupported') throw new Error(UNAVAILABLE);
  // A run on open asks no password: the tab waits for the user's Run.
  if (profile.availability === 'credentials-required') {
    if (request.origin === 'autoRun' || !(await env.askPassword(profile))) return null;
  }
  // A change typed during a flush waits for the next one; the offsets need the saved text.
  let tries = 0;
  do {
    if (tries === FLUSH_TRIES) throw new Error(STILL_SAVING);
    tries++;
    await env.lanes.flush(tab.id);
  } while (!env.lanes.requestSettled(tab.id));
  // With no saved base here, the record's revision goes with the record's text.
  const base = env.lanes.requestBase(tab.id);
  const text = base === undefined ? tab.request.text : (env.code(tab.id) ?? tab.request.text);
  const revision = base ?? tab.requestRevision;
  // A place of an older text runs nothing: the draft changed since that run.
  if (request.statement && request.statement.requestRevision !== revision) {
    throw new Error('The query changed since that run; run it again');
  }
  // A margin button's range runs only while the saved text still holds it.
  if (
    request.range?.text !== undefined &&
    text.slice(request.range.startUtf16, request.range.endUtf16) !== request.range.text
  ) {
    throw new Error(QUERY_CHANGED);
  }
  // Several ranges with text: Run takes none of them, as on a MongoDB tab.
  if (!request.statement && !request.range && env.sqlOffsets(tab.id)?.several) {
    throw new Error(SEVERAL_SELECTIONS_TEXT);
  }
  const offsets = request.statement
    ? {
        selectionStart: request.statement.startUtf16,
        selectionEnd: request.statement.endUtf16,
        cursorOffset: request.statement.startUtf16
      }
    : request.range
      ? {
          selectionStart: request.range.startUtf16,
          selectionEnd: request.range.endUtf16,
          cursorOffset: request.range.startUtf16
        }
      : scriptOffsets(request, env.sqlOffsets(tab.id), text.length);
  if (
    !request.script &&
    !request.statement &&
    !request.range &&
    !request.explain &&
    offsets.selectionStart === offsets.selectionEnd
  ) {
    env.onCaretRun?.(tab.id);
  }
  const place = {
    tabId: tab.id,
    expectedRequestRevision: revision,
    selectionStart: within(offsets.selectionStart, text.length),
    selectionEnd: within(offsets.selectionEnd, text.length),
    cursorOffset: within(offsets.cursorOffset, text.length)
  };
  const resultLimit = request.resultLimit ?? tab.resultLimit;
  // The caller's request, else the Explain menu's choice, else the engine default.
  const explainRequest = request.explain
    ? (request.explainRequest ?? (await env.explainChoice?.(profile.id)) ?? undefined)
    : undefined;
  // Manual commit: a write opens the tab's transaction, on an engine with one.
  const manual = runs.manualCommit(tab.id) && sqlClientAdapterOf(tab.providerId)?.sessions === true;
  const vars = {
    ...place,
    resultLimit,
    ...(request.rowOffset ? { rowOffset: request.rowOffset } : {}),
    ...(request.explain ? { explain: true, ...(explainRequest ? { explainRequest } : {}) } : {}),
    ...(request.origin === 'autoRun' ? { autoRun: true } : {}),
    ...(manual ? { manualCommit: true } : {})
  };
  // A script has no Explain or run on open; in Manual commit it stops at its first error.
  const scriptVars: Omit<ScriptExecuteVars, 'operationId'> = {
    ...place,
    resultLimit,
    onError: manual ? 'stop' : (runs.scriptOnError(tab.id) ?? 'stop'),
    ...(manual ? { session: true } : {})
  };
  const send = (operationId: string, writeReviewToken?: string) => {
    const token = writeReviewToken === undefined ? {} : { writeReviewToken };
    return request.script
      ? env.executeScript({ ...scriptVars, operationId, ...token })
      : env.executeProvider({ ...vars, operationId, ...token });
  };
  const prepareReview = (vars: WriteReviewVars) =>
    request.script
      ? env.prepareScriptReview({ ...vars, ...(manual ? { session: true } : {}) })
      : env.prepareWriteReview({ ...vars, ...(manual ? { manualCommit: true } : {}) });
  const prepared: Prepared = {
    ...(request.origin === 'autoRun' ? { quiet: true } : {}),
    ...(request.script ? { script: true } : {}),
    send: (operationId) => send(operationId),
    askPassword: (refused) => env.askPassword(profile, refused),
    // MongoDB's confirm through the SQL adapter, then one send with the token.
    async review() {
      const ask = async (): Promise<SqlWriteReview | null> => {
        try {
          return await prepareReview(place);
        } catch (error) {
          env.toastError(failedText('query'), failureDetail(error, failedText('query')));
          return null;
        }
      };
      let review = await ask();
      // A token near its 60 s end is renewed after the confirm; the confirm shows again only if
      // the facts changed.
      while (review !== null) {
        if (!(await env.confirm(sqlWriteConfirm(review)))) return null;
        if (runs.now() < review.expiresAt - REVIEW_MARGIN_MS) break;
        const shown: SqlWriteReview = review;
        review = await ask();
        if (review !== null && sameFacts(shown, review)) break;
      }
      if (review === null) return null;
      const { token } = review;
      const { review: _asked, ...rest } = prepared;
      return { ...rest, send: (operationId) => send(operationId, token) };
    },
    answered(operationId, answer) {
      if (!runs.isNewestSend(tab.id, operationId)) return;
      const { statement } = answer as ProviderRunAnswer;
      const source = text.slice(statement.sourceStartUtf16, statement.sourceEndUtf16);
      runs.place(tab.id, {
        operationId,
        // The sidecar picks the request; the adapter names the prefix.
        executedText: `${explainPrefixOf(tab.providerId, statement)}${source}`,
        sourceStartUtf16: statement.sourceStartUtf16,
        sourceEndUtf16: statement.sourceEndUtf16,
        prefixUtf16: statement.prefixUtf16,
        ...(statement.explain ? { explain: statement.explain } : {}),
        requestRevision: vars.expectedRequestRevision
      });
    }
  };
  return prepared;
}

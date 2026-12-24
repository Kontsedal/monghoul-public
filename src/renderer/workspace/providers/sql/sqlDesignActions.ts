/**
 * The table dialogs' writes from the renderer: the sidecar builds and reviews
 * the design's one statement (`providerActions.prepareDesign`), MongoDB's write confirm asks only
 * when the review has reasons or the connection is write-protected, and `executeDesign` runs it
 * with the review's token. The dialog shows the statement before Create, so a plain create asks
 * nothing more, as a Rename does. The answer goes back to the caller with no toast: a dialog shows
 * its own error and stays open, and a menu row toasts.
 */

import { errorMessage } from '@renderer/data/mutations';
import type { AppDeps } from '@renderer/platform/deps';
import type { ConfirmOptions } from '@renderer/platform/services';
import { ACTION_REVIEW_INVALID_TEXT } from '@shared/providers/sql/sqlTreeAction';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';
import { designStatement } from '@shared/providers/sql/tableDesign/tableDesign';
import type { TableDesign } from '@shared/providers/sql/tableDesign/tableDesign.types';
import { nanoid } from 'nanoid';
import { PROTECTED_WRITE_CONFIRM, sqlWriteProtection } from './sqlWriteConfirm';

/** What the caller learns while the run goes on, and what it can stop. */
export interface SqlDesignRunHooks {
  /** The statement is about to go to the server: from here Stop cancels it there. */
  onExecute?: () => void;
  /** Stop was asked before the statement went out: it does not go out. */
  stopped?: () => boolean;
}

/** Whether a second review asks the same question as the first: its protection and reasons. */
const sameQuestion = (first: SqlWriteReview, again: SqlWriteReview) =>
  first.writeProtected === again.writeProtected &&
  first.reasons.join('\n') === again.reasons.join('\n');

/** How a design's run ended. `declined` is a No in the confirm; `refused` is the prepare's no. */
export type SqlDesignOutcome =
  | { status: 'success'; operationId: string; notices: string[] }
  | { status: 'declined' }
  | { status: 'refused'; message: string }
  | {
      status: 'error' | 'unknown' | 'cancelled' | 'rejected';
      operationId: string;
      message: string;
      notices: string[];
    };

/** The verb of a design, as the confirm's title and button say it. */
export function designVerb(design: TableDesign): string {
  switch (design.action) {
    case 'create-table':
      return 'Create Table';
    case 'add-column':
      return 'Add Column';
    case 'create-index':
      return 'Create Index';
    case 'materialize-index':
      return 'Build Index';
    case 'analyze':
      return 'Analyze';
    case 'vacuum':
      return design.analyze ? 'Vacuum and Analyze' : 'Vacuum';
    default:
      return 'Optimize Table';
  }
}

/**
 * The confirm of a design's review: the protected question on a write-protected connection, or
 * the reasons' question. The strip shows the statement and the reasons.
 */
function designConfirm(design: TableDesign, review: SqlWriteReview): ConfirmOptions {
  const protection = sqlWriteProtection(review);
  if (review.writeProtected) return { ...PROTECTED_WRITE_CONFIRM, protection };
  const verb = designVerb(design);
  return {
    title: verb,
    message: 'This change cannot be undone, and it can rewrite data. Run it anyway?',
    confirmLabel: verb,
    cancelLabel: 'Cancel',
    variant: 'danger',
    protection
  };
}

type Deps = Pick<AppDeps, 'trpc' | 'confirm'>;

async function prepare(
  deps: Deps,
  connectionId: string,
  design: TableDesign
): Promise<SqlWriteReview | { refused: string }> {
  try {
    return await deps.trpc.providerActions.prepareDesign.mutate({ connectionId, design });
  } catch (error) {
    return { refused: errorMessage(error, 'The change could not be prepared.') };
  }
}

/**
 * Runs a design after the review, and after a yes when the review asks. `operationId` is the
 * caller's, so a Stop can cancel the run with `operations.cancelTask` while it waits.
 */
export async function runSqlDesignAction(
  deps: Deps,
  connectionId: string,
  design: TableDesign,
  operationId: string = nanoid(),
  hooks: SqlDesignRunHooks = {}
): Promise<SqlDesignOutcome> {
  const stoppedOutcome = (): SqlDesignOutcome => ({
    status: 'cancelled',
    operationId,
    message: 'The change was stopped before it ran.',
    notices: []
  });
  const first = await prepare(deps, connectionId, design);
  if ('refused' in first) return { status: 'refused', message: first.refused };
  if (first.reasons.length > 0 || first.writeProtected) {
    const yes = await deps.confirm.ask(designConfirm(design, first));
    if (!yes) return { status: 'declined' };
  }
  const execute = (token: string) => {
    hooks.onExecute?.();
    return deps.trpc.providerActions.executeDesign.mutate({
      connectionId,
      design,
      operationId,
      writeReviewToken: token
    });
  };
  if (hooks.stopped?.()) return stoppedOutcome();
  let answer: Awaited<ReturnType<typeof execute>>;
  try {
    answer = await execute(first.token);
  } catch (error) {
    const message = errorMessage(error, 'Unknown error');
    // A token that expired while the confirm was open: one new review of the same statement runs
    // with no second question when it asks what the first asked. Write protection turned on, or a
    // new reason, asks again.
    if (message !== ACTION_REVIEW_INVALID_TEXT) return { status: 'refused', message };
    const again = await prepare(deps, connectionId, design);
    if ('refused' in again) return { status: 'refused', message: again.refused };
    if (again.text !== first.text) return { status: 'refused', message };
    if (!sameQuestion(first, again) && (again.reasons.length > 0 || again.writeProtected)) {
      const yes = await deps.confirm.ask(designConfirm(design, again));
      if (!yes) return { status: 'declined' };
    }
    if (hooks.stopped?.()) return stoppedOutcome();
    try {
      answer = await execute(again.token);
    } catch (retryError) {
      return { status: 'refused', message: errorMessage(retryError, 'Unknown error') };
    }
  }
  const notices = answer.notices ?? [];
  if (answer.status === 'success') {
    return { status: 'success', operationId: answer.operationId, notices };
  }
  return {
    status: answer.status,
    operationId: answer.operationId,
    message: answer.message ?? `The change ended as ${answer.status}.`,
    notices
  };
}

/**
 * Stops a design's run that waits, such as a long index build. `stopDesign` stops a run that
 * registered, and keeps a Stop for a run the sidecar still plans, so it answers true for both.
 */
export async function cancelSqlDesignAction(
  deps: Pick<AppDeps, 'trpc'>,
  operationId: string,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
): Promise<void> {
  // The Stop and `executeDesign` are two requests, and the Stop can reach the sidecar before
  // the route starts. The sidecar then knows no run, so the Stop asks again for about a second.
  for (let attempt = 0; attempt < 5; attempt++) {
    const answer = await deps.trpc.providerActions.stopDesign
      .mutate({ operationId })
      .catch(() => undefined);
    if (answer?.stopped !== false) return;
    await wait(250);
  }
}

/** The database and schema of a design's draft. SQLite has one file, `main`. */
function placeOf(design: TableDesign): { database: string; schema: string | null } {
  const target = design.target;
  if (target.providerId === 'postgresql') {
    return { database: target.database, schema: target.schema };
  }
  if (target.providerId === 'clickhouse') return { database: target.database, schema: null };
  return { database: 'main', schema: null };
}

/**
 * Open as Draft: a SQL draft with the builder's own text, with no formatter, so the draft holds the
 * statement the dialog showed. Nothing runs. Answers the new tab's ID, or null (with a toast).
 */
export async function openSqlDesignDraft(
  deps: Pick<AppDeps, 'trpc' | 'toast' | 'editorBuffer'>,
  connectionId: string,
  design: TableDesign
): Promise<string | null> {
  const built = designStatement(design);
  if (!built.ok) return null;
  const place = placeOf(design);
  try {
    const { id: tabId } = await deps.trpc.providerTabs.create.mutate({
      connectionId,
      title: designVerb(design),
      request: {
        version: 1,
        providerId: design.target.providerId,
        kind: 'sql',
        database: place.database,
        schema: place.schema,
        text: built.text,
        parameters: []
      }
    });
    deps.editorBuffer.requestFocus(tabId);
    return tabId;
  } catch (error) {
    deps.toast.error('Could not open the query', {
      detail: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

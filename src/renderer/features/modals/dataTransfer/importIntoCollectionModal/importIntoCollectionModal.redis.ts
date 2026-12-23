/**
 * The Redis part of the import window: MongoDB's window through an adapter. After a file pick
 * the sidecar reads the file only
 * (`redisImport.preview`): its server and database, its key count and five keys. A file that is
 * not whole, a newer file and a read-only connection keep Start off with their words.
 *
 * The write strategy select says the two modes in Redis's words: Insert is "Skip keys that
 * exist" and Upsert is "Replace keys that exist". Start asks the review when it is
 * needed: replace always, with the count of the file's keys that exist now, and skip on a
 * write-protected connection. The import then runs as one operation with Stop (`longTask`).
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import type { ImportFormSignals } from '@renderer/features/modals/dataTransfer/forms/importForm';
import type { ConfirmOptions } from '@renderer/platform/services';
import type { LongTaskHandle } from '@renderer/workspace/longTask';
import { REDIS_NO_UNDO_NOTE } from '@renderer/workspace/providers/redis/redisWriteConfirm';
import type {
  RedisImportMode,
  RedisImportPreview,
  RedisImportReview
} from '@shared/providers/redis/redisKeysImport';

export const IMPORT_READ_ONLY_TEXT =
  'This connection is read-only. Change its access mode to import keys.';

/** What a covered window keeps of its Redis part: the file's read. */
export interface RedisImportKept {
  preview: RedisImportPreview | null;
}

/** The two modes in the window's strategy select. */
export const modeOf = (strategy: string): RedisImportMode =>
  strategy === 'upsert' ? 'replace' : 'skip';

const count = (n: number) => n.toLocaleString('en-US');
const keysOf = (n: number) => `${count(n)} ${n === 1 ? 'key' : 'keys'}`;

/**
 * The replace confirm's count in words: "N keys of the file exist in
 * dbM". It never says that no key exists unless the count read every key and the server checked
 * each one: a count that stopped early says how many keys it read, and the keys
 * the server refused to check are named by the server's prefix.
 */
export function replaceCountText(review: RedisImportReview): string {
  const db = `db${review.database}`;
  const { existing, unknown, checked } = review;
  const part = review.counted === 'part';
  const exist = existing === 1 ? 'exists' : 'exist';
  const again = existing === 1 ? 'It will be' : 'They will be';
  const found = part
    ? existing === 0
      ? `None of the first ${keysOf(checked)} of the file exists in ${db}.`
      : `${count(existing)} of the first ${keysOf(checked)} of the file ${exist} in ${db}. ${again} deleted and written again.`
    : existing === 0
      ? unknown > 0
        ? `None of the keys the server checked exists in ${db}.`
        : `No key of the file exists in ${db} now.`
      : `${keysOf(existing)} of the file ${exist} in ${db}. ${again} deleted and written again.`;
  const rest = part
    ? ' The count stopped there, so the keys after them were not checked. Each one of them that exists is replaced too.'
    : '';
  const refused =
    unknown > 0
      ? ` The server refused to check ${keysOf(unknown)} (${review.refusal ?? 'ERR'}). ${unknown === 1 ? 'It may exist, and is replaced if it does.' : 'They may exist, and are replaced if they do.'}`
      : '';
  // Replace writes every key of the file: a key that another client writes meanwhile is replaced.
  const tail =
    existing === 0 && unknown === 0 && !part
      ? ' A key that another client writes during the import is replaced too.'
      : '';
  return `${found}${rest}${refused}${tail}`;
}

/** The confirm of an import's review: replace with its count, or a protected connection's words. */
export function redisImportConfirm(review: RedisImportReview, fileName: string): ConfirmOptions {
  const replace = review.mode === 'replace';
  return {
    title: replace ? 'Replace Existing Keys' : 'Write-Protected Connection',
    message: replace
      ? replaceCountText(review)
      : 'This import writes to protected scope. Continue anyway?',
    confirmLabel: replace ? 'Replace Anyway' : 'Import Anyway',
    cancelLabel: 'Cancel',
    variant: 'danger',
    note: REDIS_NO_UNDO_NOTE,
    protection: {
      kind: review.writeProtected ? 'protected' : 'destructive',
      connectionName: review.connectionName,
      dbName: `db${review.database}`,
      operations: review.reasonLabels.length > 0 ? review.reasonLabels : ['Import keys'],
      // Facts, not a statement: an `IMPORT ... INTO` line would read as a command.
      values: [
        { label: 'file', text: fileName },
        { label: 'mode', text: replace ? 'Replace keys that exist' : 'Skip keys that exist' }
      ]
    }
  };
}

export function redisImportPart(
  ctx: Ctx,
  input: {
    connectionId: string;
    database: number;
    form: ImportFormSignals;
    fileGrant: ReadSignal<string>;
    restored?: RedisImportKept | undefined;
  }
) {
  const { connectionId, database, form, fileGrant, restored } = input;
  const preview = signal<RedisImportPreview | null>(restored?.preview ?? null);
  const previewError = signal<string | null>(null);
  const loading = signal(false);
  /** Start's review and confirm are open: a second click starts nothing. */
  const starting = signal(false);
  /** The review runs: replace counts the file's keys that exist, which can take seconds. */
  const preparing = signal(false);
  let disposed = false;
  let review: AbortController | null = null;
  ctx.onDispose(() => {
    disposed = true;
    review?.abort();
  });

  let request = 0;
  /** Reads the file again; an older answer is dropped. */
  async function loadPreview(grant: string): Promise<void> {
    const mine = ++request;
    loading.set(true);
    previewError.set(null);
    try {
      const answer = await ctx.deps.trpc.redisImport.preview.mutate({
        connectionId,
        database,
        grant
      });
      if (mine === request) preview.set(answer);
    } catch (error) {
      if (mine !== request) return;
      preview.set(null);
      previewError.set(errorMessage(error, 'Could not read the file.'));
    } finally {
      if (mine === request) loading.set(false);
    }
  }
  ctx.effect(() => {
    const grant = fileGrant.value;
    if (grant !== '') void loadPreview(grant);
  });

  /** Why Start is off for a file that was read, or null. */
  const problem = computed((): string | null => {
    const write = preview.value?.write;
    if (write === 'read-only') return IMPORT_READ_ONLY_TEXT;
    return null;
  });

  async function start(task: Pick<LongTaskHandle, 'start' | 'sent' | 'reset'>): Promise<void> {
    if (starting.peek() || disposed) return;
    starting.set(true);
    try {
      await startOnce(task);
    } finally {
      if (!disposed) starting.set(false);
    }
  }

  async function startOnce(task: Pick<LongTaskHandle, 'start' | 'sent' | 'reset'>): Promise<void> {
    const answer = preview.peek();
    const grant = fileGrant.peek();
    if (!answer || grant === '') return;
    const mode = modeOf(form.writeStrategy.peek());
    let token: string | undefined;
    // Replace always asks; skip asks on a write-protected connection only.
    if (mode === 'replace' || answer.writeProtected) {
      const abort = new AbortController();
      review = abort;
      let reviewed: RedisImportReview;
      preparing.set(true);
      try {
        reviewed = await ctx.deps.trpc.redisImport.prepare.mutate(
          { connectionId, database, grant, mode, operationId: crypto.randomUUID() },
          { signal: abort.signal }
        );
      } catch (error) {
        if (disposed) return;
        ctx.deps.toast.error('Could not prepare the import', {
          detail: errorMessage(error, 'Unknown error')
        });
        return;
      } finally {
        if (review === abort) review = null;
        if (!disposed) preparing.set(false);
      }
      if (disposed) return;
      if (
        !(await ctx.deps.confirm.ask(redisImportConfirm(reviewed, answer.fileName))) ||
        disposed
      ) {
        return;
      }
      token = reviewed.token;
    }
    const operationId = task.start('Starting import...');
    try {
      await task.sent(
        ctx.deps.trpc.redisImport.start.mutate({
          connectionId,
          database,
          grant,
          mode,
          operationId,
          ...(token === undefined ? {} : { writeReviewToken: token })
        })
      );
    } catch (error) {
      ctx.deps.log.error('Import failed', error);
      ctx.deps.toast.error('Import failed', { detail: errorMessage(error, 'Unknown error') });
      if (disposed) return;
      task.reset();
    }
  }

  return {
    database,
    preview,
    previewError,
    loading,
    problem,
    starting,
    preparing,
    kept: (): RedisImportKept => ({ preview: preview.peek() }),
    canImport: computed(
      () => preview.value !== null && !loading.value && !starting.value && problem.value === null
    ),
    start
  };
}

export type RedisImportPart = ReturnType<typeof redisImportPart>;

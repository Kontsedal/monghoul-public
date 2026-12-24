/**
 * A draft's copy actions and Inspect database, out of the draft's
 * controller: Copy query, Copy SQL, Copy error, and the read draft that holds a
 * write's SQL as a comment. The controller spreads them into its API, so the names stay.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { WRITE_OUTCOME_UNKNOWN_TEXT } from '@shared/providers/sql/sqlResult';
import {
  type ResultOutcome,
  serverCodeOf,
  WRITE_NOT_SAVED_TEXT
} from './resultArea/providerQuery.result';

export interface CopyInputs {
  /** The editor's request, saved or not. */
  local: ReadSignal<SqlRequest | null>;
  record: ReadSignal<ProviderQueryTab | undefined>;
  outcome: ReadSignal<ResultOutcome>;
  /** The statement the shown result ran, when this window sent it, else the saved text. */
  shownSql: () => { text: string; ran: boolean };
}

export function createProviderCopy(ctx: Ctx, inputs: CopyInputs) {
  const { local, record, outcome, shownSql } = inputs;
  return {
    /** Copy query: the local text, saved or not. */
    copyQuery(): void {
      const text = local.peek()?.text ?? record.peek()?.request.text ?? '';
      void ctx.deps.clipboard
        .writeText(text)
        .then(() => ctx.deps.toast.success('Copied to clipboard'))
        .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
    },
    /**
     * Copy SQL: the statement the shown result ran, when this window sent it,
     * else the draft's saved text. A write with an unknown outcome offers it in place of Retry.
     */
    copySql(): void {
      void ctx.deps.clipboard
        .writeText(shownSql().text)
        .then(() => ctx.deps.toast.success('Copied to clipboard'))
        .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
    },
    /**
     * Inspect database: a new read draft on the write's connection, database and schema,
     * with the write's SQL as a comment, so nothing in it runs. An unknown outcome stays unknown:
     * nothing checks the database for the user. A restored write's draft says that its returned
     * rows are gone.
     */
    async inspectDatabase(): Promise<void> {
      const tab = record.peek();
      if (!tab) return;
      const sql = shownSql();
      // PostgreSQL ends a `--` comment at CR as at LF: each part is its own comment.
      const lines = sql.text.split(/\r\n|\r|\n/).map((line) => `-- ${line}`);
      // A restored write committed, and only its returned rows are gone.
      const head =
        outcome.peek().kind === 'notSaved' ? WRITE_NOT_SAVED_TEXT : WRITE_OUTCOME_UNKNOWN_TEXT;
      try {
        await ctx.deps.trpc.providerTabs.create.mutate({
          connectionId: tab.connectionId,
          title: 'Inspect database',
          request: {
            ...tab.request,
            text: [
              `-- ${head}`,
              sql.ran
                ? '-- The write that ran:'
                : "-- The draft's text (it holds the write that ran):",
              ...lines,
              ''
            ].join('\n'),
            parameters: []
          }
        });
      } catch (error) {
        ctx.deps.toast.error('Failed to open a draft', {
          detail: error instanceof Error ? error.message : String(error)
        });
      }
    },
    /** Copy the error's code, SQLSTATE and message. */
    copyError(): void {
      const o = outcome.peek();
      if (!('error' in o)) return;
      const { code, message } = o.error;
      const server = serverCodeOf(o.error);
      const text = `${code}${server ? ` (${server})` : ''}: ${message}`;
      void ctx.deps.clipboard
        .writeText(text)
        .then(() => ctx.deps.toast.success('Copied to clipboard'))
        .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
    }
  };
}

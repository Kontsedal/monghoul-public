/** The runs a user starts on the draft: Run, Explain, Stop, Retry and Reload rows. */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { explainRequestOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { SCRIPT_WRITE_UNKNOWN } from '@shared/providers/sql/sqlScript';
import type { ProviderMutation } from './edit/providerQuery.mutation';
import { windowRequest } from './grid/providerQuery.window';
import type { RunPhase } from './providerQuery.phase';
import type { ResultOutcome } from './resultArea/providerQuery.result';
import type { ProviderScript } from './resultArea/providerQuery.script';

/** Why Reload rows did not run. */
export const RELOAD_NOT_OWN_TEXT =
  'The query changed since that read, or another window ran it. Run it again to edit; Copy draft keeps the changes.';

export function createRunCommands(
  ctx: Ctx,
  {
    tabId,
    phase,
    outcome,
    readResult,
    previous,
    script,
    mutation
  }: {
    tabId: string;
    phase: ReadSignal<RunPhase>;
    outcome: ReadSignal<ResultOutcome>;
    readResult: ReadSignal<SqlResult | null>;
    /** The result is of an older request than the one in the editor. */
    previous: ReadSignal<boolean>;
    script: Pick<ProviderScript, 'isScript' | 'retry'>;
    mutation: Pick<ProviderMutation, 'stagedOperationId' | 'prepareReload' | 'cancelReload'>;
  }
) {
  const runs = ctx.deps.commands.runs();
  return {
    /** Run the selection or the statement at the caret. */
    run(): void {
      void runs.execute(tabId);
    },
    /** The run on open of a fresh tab: a read only; anything else ends quietly. */
    autoRun(): void {
      void runs.execute(tabId, { origin: 'autoRun' });
    },
    /** Run a statement of the text from its margin button; nothing while a run is on. */
    runRange(startUtf16: number, endUtf16: number): void {
      if (phase.peek() !== 'idle') return;
      // The text the button stood for: the run refuses when the saved text moved it.
      const text = ctx.deps.editorBuffer.getCode(tabId)?.slice(startUtf16, endUtf16);
      void runs.execute(tabId, {
        range: { startUtf16, endUtf16, ...(text === undefined ? {} : { text }) }
      });
    },
    /** Run `EXPLAIN` of the statement with the connection's choice. */
    explain(): void {
      if (phase.peek() !== 'idle') return;
      void runs.execute(tabId, { explain: true });
    },
    /** Stop the run; one the tab knows only by its stored mark is adopted first. */
    stop(): void {
      runs.stop(tabId);
    },
    /** The failed statement again when unchanged and sent here, else the one at the caret. */
    retry(): void {
      const o = outcome.peek();
      // A write whose commit is not known never runs again from here.
      if ('error' in o && o.error.code === SCRIPT_WRITE_UNKNOWN) return;
      // A script runs again as a script.
      if (script.isScript.peek()) {
        void script.retry();
        return;
      }
      const place = runs.placed.peek().get(tabId);
      if (
        'result' in o &&
        place &&
        place.operationId === o.result.operationId &&
        !previous.peek()
      ) {
        void runs.execute(tabId, {
          statement: {
            startUtf16: place.sourceStartUtf16,
            endUtf16: place.sourceEndUtf16,
            requestRevision: place.requestRevision
          },
          ...windowRequest(o.result),
          ...explainRequestOf(place)
        });
        return;
      }
      void runs.execute(tabId);
    },
    /** Rerun the draft's own read and move the draft to the new rows, with no discard question. */
    async reloadRows(): Promise<void> {
      // Only the draft's own read, never the statement at the caret.
      const place = runs.placed.peek().get(tabId);
      if (
        place === undefined ||
        place.operationId !== mutation.stagedOperationId() ||
        place.prefixUtf16 !== 0 ||
        previous.peek()
      ) {
        ctx.deps.toast.info('Rows not reloaded', { detail: RELOAD_NOT_OWN_TEXT });
        return;
      }
      const reason = mutation.prepareReload();
      if (reason !== null) {
        ctx.deps.toast.info('Nothing to reload', { detail: reason });
        return;
      }
      const answer = await runs.execute(tabId, {
        keepDraft: true,
        ...windowRequest(readResult.peek()),
        statement: {
          startUtf16: place.sourceStartUtf16,
          endUtf16: place.sourceEndUtf16,
          requestRevision: place.requestRevision
        }
      });
      // A read that did not start, or was refused, takes the draft nowhere.
      if (answer !== 'ran') mutation.cancelReload();
    }
  };
}

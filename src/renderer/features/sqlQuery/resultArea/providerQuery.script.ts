/**
 * The script state of a SQL draft: the result of a Run script is a summary,
 * and `script` holds how each statement ended and the grids it kept. The area shows a tab row:
 * Statements, then one tab per kept grid. A success with grids opens on its first grid; any other
 * end opens on Statements, because a failed script has no summary table, only its steps.
 *
 * The choice of tab holds for one summary only, so the next script opens on its own default.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { operationsMap } from '@renderer/data/operationsFeed';
import type { RunOutcome, RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { SCRIPT_WRITE_UNKNOWN, type SqlScriptOnError } from '@shared/providers/sql/sqlScript';
import {
  defaultScriptTabOf,
  type ResultOutcome,
  STATEMENTS_TAB,
  scriptCountsText,
  scriptTabsOf,
  stepRowsOf
} from './providerQuery.result';

export interface ScriptInputs {
  tabId: string;
  outcome: ReadSignal<ResultOutcome>;
  /** The shown result is of an older text (`isPreviousResult`): its places are not the editor's. */
  previous: ReadSignal<boolean>;
  runs: RunSubmissions;
  /** The tab's running operation, whose row says how far a script got. */
  runningOperation: ReadSignal<string | undefined>;
  /** The draft's engine has Manual-commit transactions, which Run all joins. */
  transactions: ReadSignal<boolean>;
}

export function createProviderScript(ctx: Ctx, inputs: ScriptInputs) {
  const { tabId, runs } = inputs;
  /** The shown summary, whatever its end: a failed script has its steps and kept grids too. */
  const result = computed<SqlResult | null>(() => {
    const o = inputs.outcome.value;
    return 'result' in o && o.result.script ? o.result : null;
  });
  const steps = computed(() => stepRowsOf(result.value));
  // Run all of a tab in Manual commit runs in the tab's transaction.
  const transaction = computed(
    () => inputs.transactions.value && runs.manualCommit.value.has(tabId)
  );
  const tabs = computed(() => scriptTabsOf(result.value));
  /** The tab the user picked, for one summary. */
  const picked = signal<{ operationId: string; tab: string } | null>(null);
  const activeTab = computed(() => {
    const r = result.value;
    if (r === null) return STATEMENTS_TAB;
    const choice = picked.value;
    if (choice?.operationId === r.operationId && tabs.value.some((t) => t.id === choice.tab)) {
      return choice.tab;
    }
    return defaultScriptTabOf(r);
  });
  /** The kept grid of the active tab, or null on Statements. */
  const shown = computed<SqlResult | null>(() => {
    const kept = tabs.value.find((t) => t.id === activeTab.value)?.kept;
    return kept === undefined ? null : (result.value?.script?.results[kept] ?? null);
  });

  return {
    /** Whether the shown result is a script's summary. */
    isScript: computed(() => result.value !== null),
    result,
    steps,
    /** "5 of 6 statements succeeded, 1 failed". */
    counts: computed(() => scriptCountsText(steps.value)),
    tabs,
    activeTab,
    shown,
    /** "Statement 3 of 12" while a script runs: its operation row's text, once it reported. */
    progress: computed(() => {
      const running = inputs.runningOperation.value;
      const info = running === undefined ? undefined : operationsMap.value.get(running)?.info;
      return info && info.progress !== null ? info.progressDescription : null;
    }),
    /** A step's place is the editor's only while the draft is unchanged since the script. */
    linkable: computed(() => !inputs.previous.value),
    /**
     * This tab's On error choice; Stop when none was made, and in one transaction, which stops at
     * its first error.
     */
    onError: computed<SqlScriptOnError>(() =>
      transaction.value ? 'stop' : (runs.scriptOnError.value.get(tabId) ?? 'stop')
    ),
    setOnError(onError: SqlScriptOnError): void {
      runs.setScriptOnError(tabId, onError);
    },
    /** Run all runs every statement in the tab's transaction: the tab is in Manual commit. */
    transaction,
    selectTab(tab: string): void {
      const r = result.peek();
      if (r !== null) picked.set({ operationId: r.operationId, tab });
    },
    /** Select a step's statement in the editor; false when its place is not the editor's. */
    goToStep(index: number): boolean {
      const step = steps.peek()[index];
      if (step === undefined || inputs.previous.peek()) return false;
      return ctx.deps.editorBuffer.revealSqlRange(tabId, step.startUtf16, step.endUtf16);
    },
    /** Run script: the selection, else the whole text. */
    run(): Promise<RunOutcome> {
      return runs.execute(tabId, { script: true });
    },
    /**
     * Run the shown script again: its own place while the draft is unchanged, else the selection
     * or the whole text, as Run script does.
     */
    retry(): Promise<RunOutcome> {
      const r = result.peek();
      // A write whose commit is not known is never run again from here.
      if (r?.error?.code === SCRIPT_WRITE_UNKNOWN) return Promise.resolve('notRun');
      if (r === null || r.statement === undefined || r.requestRevision === undefined) {
        return runs.execute(tabId, { script: true });
      }
      if (inputs.previous.peek()) return runs.execute(tabId, { script: true });
      return runs.execute(tabId, {
        script: true,
        statement: {
          startUtf16: r.statement.sourceStartUtf16,
          endUtf16: r.statement.sourceEndUtf16,
          requestRevision: r.requestRevision
        }
      });
    }
  };
}

export type ProviderScript = ReturnType<typeof createProviderScript>;

/**
 * Click-to-filter of a SQL result: a cell's Filter by
 * This Value and Exclude This Value write the condition into the query's own WHERE, and a header's
 * Sort Query Ascending and Descending write ORDER BY; then the statement runs again. One Ctrl+Z in
 * the editor takes the change back. MongoDB's Filter by This Value is not touched.
 *
 * - **The statement** is the one the result ran, as its placement recorded it, never the caret's.
 *   The editor text must still hold it: at its place, or once somewhere else (the user typed above
 *   it). Else the change is refused, so a condition never lands in text the result did not run.
 * - **The change** comes from `planFilter` or `planSort` (`editor/sql/sqlFilterEdit.ts`) and the cell's
 *   literal (`sqlFilterLiteral.ts`), through `providerQuery.filterPlan.ts`. That planning loads on
 *   demand when a result first shows, so its modules stay off the app's boot path (the boot
 *   budget); a menu opened before it loaded says so. Building a menu reads the loaded result and
 *   the editor text only; it calls no server.
 * - **Apply** replaces the text as one undo step (`replaceSqlText`), and runs the new statement as
 *   a range. The new text is a SELECT with a condition or a sort, so it runs as a read; the run asks
 *   to discard pending grid edits, as any run does.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import type { RunPlacement, RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type * as FilterPlan from './providerQuery.filterPlan';
import {
  type FilterAction,
  type FilterTarget,
  LOADING_TEXT,
  QUERY_CHANGED_TEXT
} from './providerQuery.filterTexts';

export {
  FILTER_STATEMENT_MAX,
  type FilterAction,
  type FilterTarget,
  GONE_TEXT,
  LOADING_TEXT,
  LONG_STATEMENT_TEXT,
  NO_EDITOR_TEXT,
  NO_PLACE_TEXT,
  QUERY_CHANGED_TEXT,
  RUN_ON_TEXT
} from './providerQuery.filterTexts';

export type FilterAvailability = { ok: true } | { ok: false; reason: string };

export interface FilterInputs {
  tabId: string;
  result: ReadSignal<SqlResult | null>;
  /** The result's placement: a current read, else null (`grid.place`). */
  place: ReadSignal<RunPlacement | null>;
  /** Whether a run is on. */
  idle: () => boolean;
  runs: Pick<RunSubmissions, 'execute'>;
  /** The draft's saved parameter values: a filter then writes a parameter. */
  parameters?: () => SqlRequest['parameters'];
  /** Save a value in the strip; `code` is the editor text that now names it. */
  setParameter?(name: string, text: string, code: string): boolean;
}

/** The planning, once loaded; one load for every tab. */
let planner: typeof FilterPlan | null = null;
let loading: Promise<void> | null = null;

/**
 * Load the planning once. A failed load (a chunk the window cannot fetch) clears itself, so the next
 * menu tries again; until then the rows say that click-to-filter loads.
 */
export function loadFilterPlanner(): Promise<void> {
  loading ??= import('./providerQuery.filterPlan').then(
    (module) => {
      planner = module;
    },
    () => {
      loading = null;
    }
  );
  return loading;
}

/** `code` with whole-text edits applied, the last one first. */
function withEdits(code: string, edits: readonly { start: number; end: number; text: string }[]) {
  let out = code;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

export function createProviderFilter(ctx: Ctx, inputs: FilterInputs) {
  const { tabId } = inputs;
  // A result on screen: the planning loads now, before its menu opens.
  ctx.effect(() => {
    if (inputs.result.value && !planner) void loadFilterPlanner();
  });

  /** The change; `literal` plans the literal even where the draft takes a parameter. */
  function plan(target: FilterTarget, action: FilterAction, literal = false) {
    if (!planner) {
      void loadFilterPlanner();
      return { reason: LOADING_TEXT };
    }
    return planner.planChange({
      result: inputs.result.peek(),
      place: inputs.place.peek(),
      idle: inputs.idle(),
      code: ctx.deps.editorBuffer.getCode(tabId),
      target,
      action,
      ...(inputs.parameters && !literal ? { parameters: inputs.parameters() } : {})
    });
  }

  return {
    /** Whether the action can change the query now, or why not: the menu row's state. */
    availability(target: FilterTarget, action: FilterAction): FilterAvailability {
      const planned = plan(target, action);
      return 'reason' in planned ? { ok: false, reason: planned.reason } : { ok: true };
    },
    /** Change the query and run it again; a refusal shows as a toast. Answers whether it ran. */
    apply(target: FilterTarget, action: FilterAction): boolean {
      let planned = plan(target, action);
      const refuse = (reason: string) => {
        ctx.deps.toast.info('Filter unavailable', { detail: reason });
        return false;
      };
      if ('reason' in planned) return refuse(planned.reason);
      // The new parameter's value goes in the strip first, with the text the edit makes.
      // A value the strip refuses (a limit) gets the literal, so the run never binds an older
      // value of the same name.
      if (planned.parameter) {
        const code = ctx.deps.editorBuffer.getCode(tabId) ?? '';
        const saved =
          inputs.setParameter?.(
            planned.parameter.name,
            planned.parameter.text,
            withEdits(code, planned.edits)
          ) ?? false;
        if (!saved) {
          const literal = plan(target, action, true);
          if ('reason' in literal) return refuse(literal.reason);
          planned = literal;
        }
      }
      const changed = ctx.deps.editorBuffer.replaceSqlText(tabId, planned.edits, {
        start: planned.start,
        text: planned.text
      });
      if (!changed) return refuse(QUERY_CHANGED_TEXT);
      // The run refuses when the saved text does not hold the new statement there.
      void inputs.runs.execute(tabId, {
        range: {
          startUtf16: planned.start,
          endUtf16: planned.start + planned.newText.length,
          text: planned.newText
        }
      });
      return true;
    }
  };
}

export type ProviderFilter = ReturnType<typeof createProviderFilter>;

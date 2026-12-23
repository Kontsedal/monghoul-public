/**
 * The Explain menu of a MongoDB query tab: the verbosity `.explain()` asks for, in the
 * split button a SQL draft's Explain has. Explain runs the choice; a row of the menu only changes
 * it. The choice is the window's, kept in its key-value store, so every MongoDB tab and the next
 * session explain the same way. Execution stats is the default.
 *
 * A row's `next` is a `SqlExplainRequest` because the menu is the SQL draft's: the mode says
 * whether the query runs, and the one option is the verbosity.
 */
import { type Ctx, signal } from '@kontsedal/olas-core';
import type {
  ExplainMenuItem,
  ExplainMenuSection
} from '@renderer/workspace/providers/sql/sqlExplainMenu';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';

export type MongodbVerbosity = 'queryPlanner' | 'executionStats' | 'allPlansExecution';

/** The key of the choice in the window's key-value store. */
export const MONGODB_EXPLAIN_KEY = 'queryTab.explainVerbosity';

/** The words of the chevron's name. */
export const MONGODB_EXPLAIN_MENU_LABEL =
  'Explain mode: Query planner, Execution stats or All plans';

const DEFAULT_VERBOSITY: MongodbVerbosity = 'executionStats';

const MODES: ReadonlyArray<{ verbosity: MongodbVerbosity; label: string; hint: string }> = [
  {
    verbosity: 'queryPlanner',
    label: 'Query planner',
    hint: 'Chooses a plan. Does not run the query to completion.'
  },
  { verbosity: 'executionStats', label: 'Execution stats', hint: 'Runs the query to measure it.' },
  { verbosity: 'allPlansExecution', label: 'All plans', hint: 'Runs every candidate plan.' }
];

/** The request a verbosity stands for: whether the query runs, and the verbosity. */
const requestOf = (verbosity: MongodbVerbosity): SqlExplainRequest => ({
  mode: verbosity === 'queryPlanner' ? 'estimate' : 'analyze',
  options: [verbosity]
});

/** The menu's words of a verbosity, or `undefined` for one the menu does not offer. */
export function mongodbModeLabel(verbosity: string | undefined): string | undefined {
  return MODES.find((mode) => mode.verbosity === verbosity)?.label;
}

/** A stored or picked choice as a verbosity; anything else is the default. */
export function verbosityOf(value: string | null | undefined): MongodbVerbosity {
  return MODES.some((mode) => mode.verbosity === value)
    ? (value as MongodbVerbosity)
    : DEFAULT_VERBOSITY;
}

/** The menu's one section, with the chosen verbosity checked. */
export function mongodbExplainMenu(chosen: MongodbVerbosity): ExplainMenuSection[] {
  const items = MODES.map(
    (mode): ExplainMenuItem => ({
      id: `mode-${mode.verbosity}`,
      label: mode.label,
      hint: mode.hint,
      kind: 'choice',
      checked: mode.verbosity === chosen,
      next: requestOf(mode.verbosity)
    })
  );
  return [{ id: 'mode', title: 'Mode', items }];
}

/** The window's choice of verbosity, and the pick that changes it. */
export function createMongodbExplain(ctx: Ctx) {
  const read = (): string | null => {
    try {
      return ctx.deps.kv.get(MONGODB_EXPLAIN_KEY);
    } catch {
      return null;
    }
  };
  const verbosity = signal<MongodbVerbosity>(verbosityOf(read()));
  return {
    verbosity,
    /** Make the request's verbosity the choice, at once and in the store. */
    choose(next: SqlExplainRequest): void {
      const picked = verbosityOf(next.options[0]);
      verbosity.set(picked);
      try {
        ctx.deps.kv.set(MONGODB_EXPLAIN_KEY, picked);
      } catch {
        // A store that refuses keeps the choice for this tab only.
      }
    }
  };
}

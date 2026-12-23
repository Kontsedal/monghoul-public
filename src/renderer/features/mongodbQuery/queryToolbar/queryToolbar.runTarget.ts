/**
 * What Run takes on a MongoDB query tab, and the words its button says. Pure.
 *
 * - A selection that holds code: Run takes it. The button says `Run selection`.
 * - A selection of only blanks and comments, one the saved code does not hold at its place
 *   (other line ends), or several selections (a multi-cursor or a column selection): Run is
 *   off, and its title says why.
 * - Else, and always in the builder: `Run` takes the whole code. MongoDB has no band, because
 *   Run never takes the statement at the caret.
 */
import { UNDER_REVIEW_RUN_HINT } from '@renderer/features/aiActivity/reviewedTabs';
import { UNAVAILABLE } from '@renderer/workspace/providers/runSubmissions';
import {
  type EditorSelection,
  editorSelectedCode,
  holdsCode,
  SELECTION_MISMATCH_TEXT,
  SEVERAL_SELECTIONS_TEXT
} from '@shared/query/querySelection';

/** What the toolbar knows that can turn Explain off, in the order the title says them. */
export interface ExplainState {
  underReview: boolean;
  /** An explain of this tab is running. */
  explaining: boolean;
  /** A run of this tab is going. */
  executing: boolean;
  hasCode: boolean;
  editorMode: 'code' | 'builder';
  hasConnection: boolean;
  hasDatabase: boolean;
  connectionUnavailable: boolean;
  /** Several ranges hold text (a SQL draft): there is no one selection to take. */
  several?: boolean;
}

/** What Run can be off for: Explain's causes, and a selection Run cannot take. */
export interface RunState extends Omit<ExplainState, 'explaining' | 'several'> {
  /** The words for a selection Run cannot take, or `undefined` when Run can take the text. */
  selectionWords?: string | undefined;
}

function noCodeWords(editorMode: 'code' | 'builder', action: 'explain' | 'run'): string {
  if (editorMode !== 'builder') return 'The editor holds no code';
  return action === 'explain'
    ? 'The Builder has no pipeline to explain yet. Add or change a stage first.'
    : 'The Builder has no pipeline to run yet. Add or change a stage first.';
}

/**
 * Why Explain is off, or `undefined` when it is on. The button is off exactly when this answers,
 * and its title says the answer, so a greyed button never goes without its reason.
 *
 * The Builder has its own words. It writes its pipeline into the tab's code when a stage is
 * added or changed, and Explain reads that code, as Run does. A Builder that has written
 * nothing yet has no pipeline to explain, whether it holds no stage or holds stages it has not
 * written out (an old record). Explain does not read the stages themselves.
 */
export function explainOffWords(state: ExplainState): string | undefined {
  if (state.underReview) return UNDER_REVIEW_RUN_HINT;
  if (state.several) return SEVERAL_SELECTIONS_TEXT;
  if (state.explaining) return 'The explain plan is still running';
  if (state.executing) return 'The query is running. Wait until it ends.';
  if (!state.hasCode) return noCodeWords(state.editorMode, 'explain');
  if (!state.hasConnection) return 'Pick a connection first';
  if (!state.hasDatabase) return 'Pick a database first';
  if (state.connectionUnavailable) return UNAVAILABLE;
  return undefined;
}

/**
 * Why Run is off, or `undefined` when it is on. Run's disabled flag and its title both come from
 * this one answer, as Explain's do from `explainOffWords`, so both engines say the same words for
 * the same cause.
 */
export function runOffWords(state: RunState): string | undefined {
  if (state.underReview) return UNDER_REVIEW_RUN_HINT;
  if (state.selectionWords) return state.selectionWords;
  if (state.executing) return 'The query is running. Wait until it ends.';
  if (!state.hasCode) return noCodeWords(state.editorMode, 'run');
  if (!state.hasConnection) return 'Pick a connection first';
  if (!state.hasDatabase) return 'Pick a database first';
  if (state.connectionUnavailable) return UNAVAILABLE;
  return undefined;
}

export interface QueryRunWords {
  label: 'Run' | 'Run selection';
  title: string;
  /** Run is off: the selection holds no code. */
  blocked: boolean;
}

const WHOLE: QueryRunWords = { label: 'Run', title: 'Run the query', blocked: false };

export function queryRunWords(
  code: string,
  selection: EditorSelection | undefined,
  editorMode: 'code' | 'builder'
): QueryRunWords {
  if (editorMode === 'builder') return WHOLE;
  const selected = editorSelectedCode(code, selection);
  if (!selected) return WHOLE;
  // The saved code does not hold the selection: Run is off, never the whole code.
  if (selected === 'mismatch') {
    return { label: 'Run selection', title: SELECTION_MISMATCH_TEXT, blocked: true };
  }
  if (selected === 'several') {
    return { label: 'Run selection', title: SEVERAL_SELECTIONS_TEXT, blocked: true };
  }
  return holdsCode(selected.text)
    ? { label: 'Run selection', title: 'Run the selected code', blocked: false }
    : { label: 'Run', title: 'The selection holds no code', blocked: true };
}

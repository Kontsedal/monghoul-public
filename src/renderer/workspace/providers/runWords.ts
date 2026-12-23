/** The words of a Run that does not go: why it stopped, and the toast that says so. */
import type { RunUnit } from './runSubmissions.types';

/** Why a Run of a tab whose profile is gone stops. */
export const UNAVAILABLE = 'The connection of this tab is unavailable';

/** Why a draft's Run stops when the user typed through every flush. */
export const STILL_SAVING = 'The query is still being saved';
/** Load more after an edit moved the part the result ran. */
export const QUERY_CHANGED = 'The query changed since that run; run it again';
/** A Run of a selection of only blanks and comments. */
export const NO_CODE_SELECTED = 'The selection holds no code';

/** The toast of a script the sidecar refused; the detail is its reason. */
export const SCRIPT_NOT_RUN_TEXT = 'The script was not run';

/** The toast of a Run that stopped before the send; the detail is its reason. */
export const notRunText = (unit: RunUnit) => `The ${unit} was not run`;

/** The toast of a stop the sidecar refused; the reason goes in its detail. */
export const STOP_FAILED_TEXT = 'Failed to stop operation';

/** The toast of a send the sidecar refused; the reason goes in its detail. */
export const failedText = (unit: RunUnit) => `Failed to execute ${unit}`;

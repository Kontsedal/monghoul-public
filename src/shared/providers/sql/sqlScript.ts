/**
 * A SQL script: Run script runs every statement of the selection, else of the
 * whole text, in order, on one connection. The whole script is planned before anything runs, so a
 * statement Monghoul refuses refuses the script.
 */

import type { SqlRequest } from './sqlRequest';

/** The most statements one script runs. */
export const SQL_SCRIPT_MAX_STATEMENTS = 200;

/** The most result grids one script keeps; a later step keeps only its row count. */
export const SQL_SCRIPT_MAX_GRIDS = 20;

/** The longest a script runs, whatever its statements' own time limit allows. */
export const SQL_SCRIPT_MAX_MS = 60 * 60_000;

/** The refusal of a script with more statements than it runs. */
export const scriptTooLongText = (count: number) =>
  `A script runs at most ${SQL_SCRIPT_MAX_STATEMENTS} statements, and this one has ${count}. Select part of it.`;

/** A refusal of one statement of a script, by its number. */
export const scriptStatementText = (index: number, message: string) =>
  `Statement ${index + 1} of the script: ${message}`;

/** The progress of a script's run, before the statement at `index`. */
export const scriptProgressText = (index: number, total: number) =>
  `Statement ${index + 1} of ${total}`;

/**
 * The error of a script that stopped because its connection was left in a state that is not known:
 * the statement after it did not run.
 */
export const scriptSessionLostText = (index: number) =>
  `Statement ${index + 1} of the script left its connection in a state that is not known, so the statements after it did not run.`;

/** The code of that stop: no statement failed, and the script did not finish. */
export const SCRIPT_SESSION_LOST = 'SCRIPT_SESSION_LOST';

/** The refusal of a script with no statement. */
export const EMPTY_SCRIPT_TEXT = 'The script has no statement to run.';

/** The error of a script that passed its own time limit. */
export const scriptTimeLimitText = (ms: number) =>
  `The script passed its time limit of ${Math.round(ms / 60_000)} minutes.`;

/**
 * The code of a script that stopped at a write whose commit was not confirmed. The script's
 * summary is a read, so it does not take the write's own `WRITE_OUTCOME_UNKNOWN`.
 */
export const SCRIPT_WRITE_UNKNOWN = 'SCRIPT_WRITE_UNKNOWN';

/** What a script does after a statement fails: stop, or run the next ones. */
export type SqlScriptOnError = 'stop' | 'continue';

/**
 * The request of a script's run: the part of the tab's text it runs and the tab's values. Only
 * the route builds it, after the plan; each statement then runs as a `sql` request of its own.
 */
export interface SqlScriptRequest extends Omit<SqlRequest, 'kind'> {
  kind: 'script';
}

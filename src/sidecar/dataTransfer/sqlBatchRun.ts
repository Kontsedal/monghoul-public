/**
 * The batch loop of a SQL table write, shared by Import into Table and Generate Data. Rows come
 * lazily, one at a time, and go to the writer in batches of `writer.batchRows` (else
 * `importBatchRows`) or `SQL_IMPORT_BATCH_BYTES`; each batch is one write with its receipt. The
 * loop stops at the first refused batch and names the row's place and what was saved. A Stop acts
 * between batches. A stop's `logText` names no row value; its `message` may, and goes only to the
 * toast.
 */
import type { WriteStrategy } from '@shared/dataTransfer';
import type { BrowseLocator } from '@shared/providers/providerTab';
import { SQL_IMPORT_BATCH_BYTES } from '@shared/providers/sql/sqlLimits';
import {
  cellText,
  importBatchRows,
  type SqlImportCell
} from '@shared/providers/sql/sqlTableImport';
import type { SqlRunProfile } from '../providers/sql/run/sqlProviders';
import type { SqlImportDescribed, SqlTableWriter } from '../providers/sql/transfer/sqlTableWriter';

/**
 * Why a run stopped: the toast's text (`message`), and the operation's and the log row's text
 * with no value of the rows (`logText`).
 */
export class SqlBatchStop extends Error {
  readonly code: string;
  readonly logText: string;
  constructor(message: string, code: string, logText: string) {
    super(message);
    this.code = code;
    this.logText = logText;
  }
}

/** One row of the source: its place for a stop's text (`line 4`, `row 12`) and its cells. */
export interface SqlBatchRow {
  place: string;
  cells: SqlImportCell[];
}

/** What the loop wrote so far. The caller reads it also after a stop. */
export interface SqlBatchTally {
  /** The rows of the committed batches. */
  committed: number;
  /** The batches sent. */
  batches: number;
  /** A batch's outcome is unknown: the windows hear of a change anyway. */
  uncertain: boolean;
  /** The writer's notes of the committed batches, each once, for the success toast. */
  notes: string[];
}

export const newBatchTally = (): SqlBatchTally => ({
  committed: 0,
  batches: 0,
  uncertain: false,
  notes: []
});

/** The success toast's text, with the run's notes after it as sentences of their own. */
export const withNotes = (text: string, tally: SqlBatchTally): string =>
  tally.notes.length === 0 ? text : `${text}. ${tally.notes.join(' ')}`;

/** The words of a stop's text: `Stopped at line 4 of a.csv`, `5 rows were imported before it`. */
export interface SqlBatchWords {
  /** What the places are of: the file's name, or the run. */
  source: string;
  /** The past tense of the write: `imported`, `generated`. */
  verb: string;
  /** What the loop did not do after a stop: `The rest of the file was not read.` */
  rest: string;
}

export const rowsText = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'row' : 'rows'}`;

const cellBytes = (cell: SqlImportCell) => Buffer.byteLength(cellText(cell) ?? '', 'utf8');

/** Runs every row of `rows` through the writer in batches; throws a `SqlBatchStop` at a stop. */
export async function runSqlBatches(
  writer: SqlTableWriter,
  rows: AsyncIterable<SqlBatchRow> | Iterable<SqlBatchRow>,
  input: {
    /** The run's operation ID: each batch is `<id>-b<n>` and the run owns it. */
    operationId: string;
    profile: SqlRunProfile;
    locator: BrowseLocator;
    described: SqlImportDescribed;
    columns: readonly string[];
    strategy: WriteStrategy;
    signal: AbortSignal;
    tally: SqlBatchTally;
    words: SqlBatchWords;
    /** After each committed batch, with the rows committed so far. */
    onCommitted?: (committed: number) => void;
  }
): Promise<void> {
  const { operationId, columns, strategy, signal, tally, words } = input;
  const { source, verb } = words;
  // The writer's own size (ClickHouse: one data part a batch), else PostgreSQL's.
  const perBatch = writer.batchRows ?? importBatchRows(columns.length);
  let pending: SqlBatchRow[] = [];
  let bytes = 0;
  let saved = 0;
  /**
   * The stop at `place`: what was saved before it. `text` is the reason; `safe` says it names no
   * value of the rows (the writer's own texts), else the stored text gives the code only, of the
   * row or, for a batch the server refused as a whole, of the batch.
   */
  const stopAt = (
    place: string,
    text: string,
    code: string,
    safe: boolean,
    refused: 'row' | 'batch' = 'row'
  ) => {
    const before =
      tally.committed === 0
        ? `No row was ${verb}.`
        : `${rowsText(tally.committed)} were ${verb} before it, in ${saved} ${saved === 1 ? 'batch' : 'batches'}. The batch that holds ${place} was not saved.`;
    const tail = `${before} ${words.rest}`;
    const reason = safe ? text : `The database refused the ${refused} (${code}).`;
    return new SqlBatchStop(
      `Stopped at ${place} of ${source}: ${text} ${tail}`,
      code,
      `Stopped at ${place} of ${source}: ${reason} ${tail}`
    );
  };
  const flush = async () => {
    if (pending.length === 0) return;
    signal.throwIfAborted();
    tally.batches += 1;
    const batch = pending;
    pending = [];
    bytes = 0;
    const outcome = await writer.writeBatch(
      {
        operationId: `${operationId}-b${tally.batches}`,
        importId: operationId,
        profile: input.profile,
        locator: input.locator,
        described: input.described,
        columns,
        rows: batch.map((row) => row.cells),
        strategy,
        clearFirst: strategy === 'drop-insert' && tally.batches === 1
      },
      signal
    );
    const first = batch[0]?.place ?? '';
    const last = batch.at(-1)?.place ?? '';
    // A batch of one row is that row's place: "line 2", not "line 2 to line 2".
    const span = first === last ? first : `${first} to ${last}`;
    switch (outcome.status) {
      case 'committed':
        tally.committed += outcome.rows;
        saved += 1;
        if (outcome.note !== undefined && !tally.notes.includes(outcome.note)) {
          tally.notes.push(outcome.note);
        }
        input.onCommitted?.(tally.committed);
        return;
      case 'refused':
        throw stopAt(
          batch[outcome.rowIndex]?.place ?? first,
          outcome.message,
          'VALUE_REFUSED',
          true
        );
      case 'failed': {
        const safe = outcome.namesNoValue === true;
        throw outcome.rowIndex === undefined
          ? stopAt(span, outcome.message, outcome.code, safe, 'batch')
          : stopAt(batch[outcome.rowIndex]?.place ?? first, outcome.message, outcome.code, safe);
      }
      case 'cancelled':
        // The run's own Stop; else something stopped the batch alone, such as a stricter write
        // protection. After the run's own Stop, a batch whose earlier request changed the table
        // (Clear table) keeps its text for the caller.
        if (signal.aborted && outcome.message === undefined) throw new Error('Operation cancelled');
        if (signal.aborted) {
          throw new SqlBatchStop(
            `The batch of ${span} of ${source} was stopped before it was sent. ${outcome.message} ${rowsText(tally.committed)} were ${verb} before it.`,
            'BATCH_CANCELLED',
            `The batch of ${span} was stopped before it was sent.`
          );
        }
        throw new SqlBatchStop(
          `The batch of ${span} of ${source} was stopped before it was sent.${outcome.message === undefined ? '' : ` ${outcome.message}`} ${rowsText(tally.committed)} were ${verb} before it.`,
          'BATCH_CANCELLED',
          `The batch of ${span} was stopped before it was sent.`
        );
      case 'unknown': {
        tally.uncertain = true;
        // The server named the row it refused.
        const row = outcome.rowIndex === undefined ? undefined : batch[outcome.rowIndex]?.place;
        const named = row === undefined ? '' : ` The server refused the row at ${row}.`;
        throw new SqlBatchStop(
          `The batch of ${span} of ${source} may or may not be saved:${named} ${outcome.message} ${rowsText(tally.committed)} were ${verb} before it.`,
          'WRITE_OUTCOME_UNKNOWN',
          `The batch of ${span}: outcome unknown.`
        );
      }
    }
  };
  for await (const row of rows) {
    const size = row.cells.reduce((sum, cell) => sum + cellBytes(cell), 0);
    if (pending.length > 0 && bytes + size > SQL_IMPORT_BATCH_BYTES) await flush();
    pending.push(row);
    bytes += size;
    if (pending.length >= perBatch) await flush();
  }
  await flush();
}

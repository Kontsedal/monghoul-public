/**
 * The one way a transfer writes a batch of documents and counts what happened to each. The import,
 * the collection copy and the database copy all use it.
 *
 * A bulk write fails in three ways, and only the driver's error says which:
 *
 * - The server refused some documents (`writeErrors`). The others are written.
 * - The driver refused a document before it sent anything, such as one over 16 MB. The batch is
 *   split until that document stands alone, so it does not take the others with it.
 * - The batch did not run or was not confirmed: a lost connection or a missing right. The driver
 *   then gives an EMPTY `writeErrors`, so a count made from it alone would call every document
 *   written. This throws `BatchStoppedError`, because the next batch would fail in the same way.
 */
import type { Document } from 'mongodb';

/** MongoDB's duplicate-key error. */
const DUPLICATE_KEY = 11000;

/** The errors the driver throws for a document it cannot send. Nothing of the batch was sent. */
const UNSENDABLE = new Set([
  'BSONError',
  'BSONVersionError',
  'MongoInvalidArgumentError',
  'RangeError',
  'TypeError'
]);

export interface DocumentFailure {
  /** The document's place in the batch. */
  index: number;
  error: string;
}

export interface BatchOutcome {
  written: number;
  /** Refused with a duplicate key. */
  duplicates: DocumentFailure[];
  /** Refused for any other reason. */
  failures: DocumentFailure[];
}

/** The batch did not run or was not confirmed. `written` is what the server confirmed of it. */
export class BatchStoppedError extends Error {
  readonly written: number;

  constructor(written: number, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'BatchStoppedError';
    this.written = written;
  }
}

interface WriteError {
  index?: number;
  code?: number;
  errmsg?: string;
}

/** The fields of the driver's `MongoBulkWriteError` that the counts come from. */
interface BulkWriteError {
  name?: string;
  message?: string;
  /** An array, or a bare object when one document failed. */
  writeErrors?: WriteError | WriteError[];
  result?: { insertedCount?: number; matchedCount?: number; upsertedCount?: number };
}

const writeErrorsOf = ({ writeErrors }: BulkWriteError): WriteError[] => {
  if (writeErrors === undefined || writeErrors === null) return [];
  return Array.isArray(writeErrors) ? writeErrors : [writeErrors];
};

const writtenBefore = ({ result }: BulkWriteError): number =>
  (result?.insertedCount ?? 0) + (result?.matchedCount ?? 0) + (result?.upsertedCount ?? 0);

/**
 * Write `batch` with `send`, and say what happened to each document.
 *
 * With `ordered`, `send` must ask the server for an ordered write. The write then ends at the first
 * refused document, and the documents after it are not counted.
 */
export async function writeDocumentBatch(
  batch: Document[],
  send: (documents: Document[]) => Promise<unknown>,
  ordered = false
): Promise<BatchOutcome> {
  if (batch.length === 0) return { written: 0, duplicates: [], failures: [] };
  try {
    await send(batch);
    return { written: batch.length, duplicates: [], failures: [] };
  } catch (thrown) {
    const error = thrown as BulkWriteError;
    const refused = writeErrorsOf(error);
    if (refused.length > 0) {
      const outcome: BatchOutcome = {
        written: ordered ? writtenBefore(error) : batch.length - refused.length,
        duplicates: [],
        failures: []
      };
      for (const { index = 0, code, errmsg } of refused) {
        const failure = { index, error: errmsg || error.message || 'Write error' };
        (code === DUPLICATE_KEY ? outcome.duplicates : outcome.failures).push(failure);
      }
      return outcome;
    }
    if (!UNSENDABLE.has(error.name ?? ''))
      throw new BatchStoppedError(writtenBefore(error), thrown);
    if (batch.length === 1) {
      const reason = error.message || 'The document cannot be written';
      return { written: 0, duplicates: [], failures: [{ index: 0, error: reason }] };
    }
    return writeInHalves(batch, send, ordered);
  }
}

async function writeInHalves(
  batch: Document[],
  send: (documents: Document[]) => Promise<unknown>,
  ordered: boolean
): Promise<BatchOutcome> {
  const middle = Math.ceil(batch.length / 2);
  const first = await writeDocumentBatch(batch.slice(0, middle), send, ordered);
  if (ordered && first.duplicates.length + first.failures.length > 0) return first;
  let second: BatchOutcome;
  try {
    second = await writeDocumentBatch(batch.slice(middle), send, ordered);
  } catch (error) {
    if (!(error instanceof BatchStoppedError)) throw error;
    throw new BatchStoppedError(first.written + error.written, error.cause);
  }
  const shifted = ({ index, error }: DocumentFailure) => ({ index: index + middle, error });
  return {
    written: first.written + second.written,
    duplicates: [...first.duplicates, ...second.duplicates.map(shifted)],
    failures: [...first.failures, ...second.failures.map(shifted)]
  };
}

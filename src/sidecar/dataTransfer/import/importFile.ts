/**
 * The import of one file into one MongoDB collection. The collection import runs it in a worker and
 * Import Database runs it for each file, so a file gives the same documents and counts either way.
 */
import type { Collection, Document } from 'mongodb';
import {
  BatchStoppedError,
  type DocumentFailure,
  writeDocumentBatch
} from '../documentBatchWriter';
import type { ImportOptions } from '../workers/workerProtocol';
import { type ImportFileFormat, openDocumentSource } from './documentSource';
import { inProgressPercent } from './progress';

const BATCH_SIZE = 1000;
/** The failures a result names. The counts cover all of them. */
const MAX_FAILURES = 100;
/** The first 10% is the open of the file, which reads an Excel file whole. */
const OPENED_PERCENT = 10;

export interface ImportCounts {
  success: number;
  failed: number;
  /**
   * Refused as an existing document under `insert`. That strategy promises to skip them, so they
   * are not failures.
   */
  duplicates: number;
  /** The first failures, by their place in the file, counted from 0. */
  failures: DocumentFailure[];
}

/** An import that ended before the end of its file. `counts` is what it did until then. */
export class ImportStoppedError extends Error {
  readonly counts: ImportCounts;
  /** True when the server took no more writes, so another file would stop too. */
  readonly writesRefused: boolean;

  constructor(counts: ImportCounts, cause: unknown, writesRefused = false) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      counts.success === 0
        ? reason
        : `Stopped after ${counts.success.toLocaleString('en-US')} imported document${counts.success === 1 ? '' : 's'}: ${reason}`,
      { cause }
    );
    this.name = 'ImportStoppedError';
    this.counts = counts;
    this.writesRefused = writesRefused;
  }
}

export interface ImportFileRequest {
  collection: Collection;
  filePath: string;
  format: ImportFileFormat;
  options?: ImportOptions;
  /** A stop ends the import before its next batch, and the counts so far are the answer. */
  signal?: AbortSignal;
  onProgress: (percent: number, text: string) => void;
}

const placeOf = ({ index, error }: DocumentFailure) =>
  `Record ${(index + 1).toLocaleString('en-US')}: ${error}`;

/** The first failure of an import, for a toast. */
export const firstFailureText = ({ failures }: Pick<ImportCounts, 'failures'>): string =>
  failures[0] ? ` First error: ${placeOf(failures[0])}` : '';

/** How a batch is sent under each strategy. Upsert replaces by `_id`. */
function sender(collection: Collection, options: ImportOptions | undefined) {
  const ordered = options?.stopOnError === true;
  if (options?.writeStrategy !== 'upsert') {
    return (batch: Document[]) => collection.insertMany(batch, { ordered });
  }
  return (batch: Document[]) =>
    collection.bulkWrite(
      // A document with no `_id` has nothing to match, so it is an insert in the same write.
      batch.map((document) =>
        document['_id'] === undefined
          ? { insertOne: { document } }
          : {
              replaceOne: {
                filter: { _id: document['_id'] },
                replacement: document,
                upsert: true
              }
            }
      ),
      { ordered }
    );
}

export async function importFile(request: ImportFileRequest): Promise<ImportCounts> {
  const { collection, filePath, format, options, signal, onProgress } = request;
  const stopOnError = options?.stopOnError === true;
  const skipDuplicates = (options?.writeStrategy ?? 'insert') === 'insert';
  const send = sender(collection, options);
  const counts: ImportCounts = { success: 0, failed: 0, duplicates: 0, failures: [] };

  const fail = (failure: DocumentFailure) => {
    counts.failed++;
    if (counts.failures.length < MAX_FAILURES) counts.failures.push(failure);
  };

  /** Write the records of a batch. Returns the first refusal, which ends a `stopOnError` import. */
  const write = async (
    batch: { index: number; document: Document }[]
  ): Promise<DocumentFailure | undefined> => {
    const outcome = await writeDocumentBatch(
      batch.map((record) => record.document),
      send,
      stopOnError
    ).catch((error: unknown) => {
      if (error instanceof BatchStoppedError) counts.success += error.written;
      throw new ImportStoppedError(counts, error, true);
    });
    counts.success += outcome.written;
    const inFile = ({ index, error }: DocumentFailure) => ({
      index: batch[index]?.index ?? index,
      error
    });
    const duplicates = outcome.duplicates.map(inFile);
    const failures = outcome.failures.map(inFile);
    if (skipDuplicates) counts.duplicates += duplicates.length;
    else failures.push(...duplicates);
    failures.sort((a, b) => a.index - b.index);
    for (const failure of failures) fail(failure);
    return failures[0] ?? duplicates[0];
  };

  /** Write a batch, and end the import when it was refused and the user asked to stop then. */
  const flush = async (batch: { index: number; document: Document }[]) => {
    const refused = await write(batch);
    if (refused && stopOnError) throw new ImportStoppedError(counts, new Error(placeOf(refused)));
  };

  onProgress(5, 'Reading the file...');
  // Before the delete, so a file that cannot be read never empties the collection.
  const source = await openDocumentSource(filePath, format, options);
  try {
    if (signal?.aborted) return counts;
    if (options?.writeStrategy === 'drop-insert') {
      await collection.deleteMany({}).catch((error: unknown) => {
        throw new ImportStoppedError(counts, error, true);
      });
    }
    onProgress(OPENED_PERCENT, 'Importing documents...');

    let batch: { index: number; document: Document }[] = [];
    const records = source.records[Symbol.asyncIterator]();
    for (;;) {
      const next = await records.next().catch((error: unknown) => {
        throw new ImportStoppedError(counts, error);
      });
      if (next.done || signal?.aborted) break;
      const record = next.value;
      if ('error' in record) {
        // The documents before it go in first, as they do before a refused one.
        if (stopOnError) await flush(batch);
        fail(record);
        if (stopOnError) throw new ImportStoppedError(counts, new Error(placeOf(record)));
        continue;
      }
      batch.push(record);
      if (batch.length < BATCH_SIZE) continue;
      await flush(batch);
      batch = [];
      onProgress(
        inProgressPercent(OPENED_PERCENT + source.fraction() * (100 - OPENED_PERCENT)),
        `Imported ${counts.success.toLocaleString('en-US')} documents (${counts.failed.toLocaleString('en-US')} failed)`
      );
    }
    if (!signal?.aborted) await flush(batch);
    return counts;
  } finally {
    source.close();
  }
}

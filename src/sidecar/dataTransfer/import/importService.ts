import { readdir, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { ImportFormat } from '@shared/dataTransfer';
import type { MongoClient } from 'mongodb';
import type { OperationsModel } from '../../operations/operationsModel';
import { collectionOfFileName } from '../collectionFileNames';
import type { ImportOptions } from '../workers/workerProtocol';
import { WorkerCancelledError } from '../workers/workerUtils';
import type { ImportFileFormat } from './documentSource';
import { firstFailureText, type ImportCounts, ImportStoppedError, importFile } from './importFile';

export type { ImportOptions };

const FORMATS: Record<ImportFormat, { file: ImportFileFormat; extensions: string[] }> = {
  json: { file: 'json', extensions: ['.json', '.jsonl', '.ndjson', '.gz'] },
  csv: { file: 'csv', extensions: ['.csv', '.tsv'] },
  excel: { file: 'xlsx', extensions: ['.xlsx', '.xls'] }
};

export interface DatabaseImportResult {
  /** The collections whose file was read to its end. */
  collections: number;
  /** The files that ended early or could not be read. */
  filesFailed: number;
  totalSuccess: number;
  totalFailed: number;
  duplicates: number;
  /** The first problem, with its collection, for the toast. */
  firstError?: string;
}

/**
 * The files of a folder that an import of `format` takes, in name order, so the order and the text
 * of a refusal are the same on every file system. A folder with such a name is no file. A file that
 * cannot be looked at stays in the list, so its import names the reason.
 */
export async function listImportFiles(
  dirPath: string,
  format: ImportFormat
): Promise<{ name: string; size: number }[]> {
  const { extensions } = FORMATS[format];
  const names = (await readdir(dirPath))
    .filter((name) => extensions.includes(extname(name).toLowerCase()))
    .sort();
  const files = await Promise.all(
    names.map(async (name) => {
      const info = await stat(join(dirPath, name)).catch(() => null);
      return info && !info.isFile() ? null : { name, size: info?.size ?? 0 };
    })
  );
  return files.filter((file) => file !== null);
}

const collectionOf = (fileName: string) =>
  collectionOfFileName(basename(fileName, extname(fileName)));

/** Two files that name one collection would import twice, or erase each other. */
function assertOneFileEach(files: readonly { name: string }[]): void {
  const named = new Map<string, string>();
  for (const { name } of files) {
    const collectionName = collectionOf(name);
    const first = named.get(collectionName);
    if (first !== undefined) {
      throw new Error(`Files ${first} and ${name} both name the collection ${collectionName}`);
    }
    named.set(collectionName, name);
  }
}

export class ImportService {
  /**
   * Import every file of a directory on the caller's client; a file name decodes `%XX`.
   *
   * A file that cannot be read is skipped, unless `stopOnError` is set. A server that takes no more
   * writes ends the import, because the next file would lose its collection under `drop-insert` and
   * then fail too.
   */
  async importDatabase(
    client: MongoClient,
    dbName: string,
    dirPath: string,
    operationsModel: Pick<OperationsModel, 'updateProgress'>,
    operationId: string,
    format: ImportFormat,
    options?: ImportOptions,
    signal?: AbortSignal,
    /** Told each collection before its file runs, so the caller can mark it written. */
    onCollectionStart?: (collectionName: string) => void
  ): Promise<DatabaseImportResult> {
    const throwIfStopped = () => {
      // Cancelled, not a partial success, so no `success` log is written.
      if (signal?.aborted) throw new WorkerCancelledError('Database import cancelled by user');
    };
    const progress = (percent: number, text: string) =>
      operationsModel.updateProgress(operationId, percent, text);
    const result: DatabaseImportResult = {
      collections: 0,
      filesFailed: 0,
      totalSuccess: 0,
      totalFailed: 0,
      duplicates: 0
    };
    const add = (collectionName: string, counts: ImportCounts) => {
      result.totalSuccess += counts.success;
      result.totalFailed += counts.failed;
      result.duplicates += counts.duplicates;
      const first = firstFailureText(counts).replace(' First error: ', '');
      if (first) result.firstError ??= `${collectionName}: ${first}`;
    };

    throwIfStopped();
    progress(5, 'Scanning directory for files...');
    const files = await listImportFiles(dirPath, format);
    if (files.length === 0) throw new Error(`No ${format.toUpperCase()} files found in directory`);
    assertOneFileEach(files);
    progress(10, `Found ${files.length} file(s) to import`);

    // The size of a file is its share of the progress.
    const totalSize = files.reduce((sum, file) => sum + file.size, 0);
    let sizeBefore = 0;
    for (const [index, file] of files.entries()) {
      throwIfStopped();
      const collectionName = collectionOf(file.name);
      onCollectionStart?.(collectionName);
      const step = `Importing ${collectionName} (${index + 1}/${files.length})`;
      const startOfFile = sizeBefore;
      try {
        const counts = await importFile({
          collection: client.db(dbName).collection(collectionName),
          filePath: join(dirPath, file.name),
          format: FORMATS[format].file,
          ...(options ? { options } : {}),
          ...(signal ? { signal } : {}),
          onProgress: (percent, text) => {
            const done = totalSize > 0 ? startOfFile + (file.size * percent) / 100 : 0;
            progress(10 + Math.floor((done / Math.max(totalSize, 1)) * 85), `${step}: ${text}`);
          }
        });
        add(collectionName, counts);
        result.collections++;
      } catch (error) {
        // An error during a stop's teardown is the stop.
        throwIfStopped();
        const reason = error instanceof Error ? error.message : String(error);
        const stopped = error instanceof ImportStoppedError ? error : undefined;
        if (options?.stopOnError || stopped?.writesRefused) {
          throw new Error(`Failed to import ${collectionName}: ${reason}`, { cause: error });
        }
        if (stopped) add(collectionName, stopped.counts);
        result.filesFailed++;
        result.firstError ??= `${collectionName}: ${reason}`;
      }
      sizeBefore += file.size;
    }
    throwIfStopped();
    if (result.collections === 0) {
      throw new Error(`No file could be imported to its end. ${result.firstError ?? ''}`.trim());
    }

    progress(
      100,
      `Database import completed: ${result.collections} collections, ${result.totalSuccess} docs succeeded, ${result.totalFailed} failed`
    );
    return result;
  }
}

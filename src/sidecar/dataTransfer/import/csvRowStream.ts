import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { CSVReadOptions, CSVRecord } from './importTypeCoercion';
import { csvParseOptions } from './importTypeCoercion';

/**
 * A CSV file as a stream of records, with byte-based progress. Streaming costs one 1,000-document
 * batch whatever the file size. Progress is bytes consumed (compressed bytes for a `.gz`), because
 * a row count would need a second read. `bytesRead` runs a little ahead of the rows seen, because
 * the stream buffers.
 */
export interface CSVRowStream {
  /** The file's size in bytes — the denominator for `fraction()`. */
  totalBytes: number;
  /** 0..1 of the file consumed. Always 1 for an empty file, never above 1. */
  fraction: () => number;
  /** The parsed records, in file order. */
  rows: AsyncIterable<CSVRecord>;
  /**
   * Stop reading and release the file handle. Safe to call more than once, and REQUIRED on an
   * early exit (a cancelled import, a `stopOnError` throw) — abandoning an async iterator does
   * not close the underlying stream, so the descriptor would stay open for the life of the
   * process.
   */
  close: () => void;
}

export async function openCSVRowStream(
  filePath: string,
  options?: CSVReadOptions
): Promise<CSVRowStream> {
  const { parse } = await import('csv-parse');
  const totalBytes = (await stat(filePath)).size;

  let bytesRead = 0;
  const file = createReadStream(filePath);
  file.on('data', (chunk) => {
    bytesRead += chunk.length;
  });

  const parser = file.pipe(parse(csvParseOptions(options)));
  // `pipe` does not pass an error on, and an error that nobody hears ends the sidecar.
  file.on('error', (error) => parser.destroy(error));
  const close = () => {
    parser.destroy();
    file.destroy();
  };

  // The first row is read here, so a file that cannot be read fails at its open.
  const rows = (parser as unknown as AsyncIterable<CSVRecord>)[Symbol.asyncIterator]();
  const first = await rows.next().catch((error: unknown) => {
    close();
    throw error;
  });

  return {
    totalBytes,
    // An empty file is complete, not divide-by-zero; and the clamp keeps a progress bar honest
    // if the file grows while it is being read.
    fraction: () => (totalBytes === 0 ? 1 : Math.min(1, bytesRead / totalBytes)),
    rows: (async function* () {
      for (let next = first; !next.done; next = await rows.next()) yield next.value;
    })(),
    close
  };
}

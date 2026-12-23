import { createWriteStream, type WriteStream } from 'node:fs';
import { createGzip } from 'node:zlib';
import { type EjsonMode, escapeFormula, type JSONFormat } from '@shared/dataTransfer';
import { isBsonValue, serializeEjson } from '../../providers/mongodb/client/bsonTagKey';

/**
 * Loaded on demand: module evaluation is most of the sidecar's boot, and most sessions export
 * nothing.
 */
const loadExcelJS = async () => (await import('exceljs')).default;
const loadCsvStringify = async () => (await import('csv-stringify')).stringify;

interface BaseWriteOptions {
  filePath: string;
  signal?: AbortSignal;
  onProgress?: (count: number) => void;
  /** Number of documents between onProgress callbacks. Defaults to 100. */
  progressInterval?: number;
}

export interface JSONWriteOptions extends BaseWriteOptions {
  ejsonMode?: EjsonMode;
  jsonFormat?: JSONFormat;
  prettyPrint?: boolean;
  compress?: boolean;
}

export interface CSVWriteOptions extends BaseWriteOptions {
  csvDelimiter?: string;
  csvFlattenArrays?: boolean;
  compress?: boolean;
  /** See `CSV_BOM`. Defaults to `true`; the export dialog offers it as "UTF-8 BOM". */
  csvBom?: boolean;
  /** Put a `'` before a text a spreadsheet would run as a formula (`escapeFormula`). Off by default. */
  csvEscapeFormulas?: boolean;
}

export interface XLSXWriteOptions extends BaseWriteOptions {
  sheetName?: string;
}

/**
 * The UTF-8 mark, on by default, so Excel does not decode in the system codepage. Optional, since
 * some parsers glue it to the first header
 * (`.wiki/pitfalls/byte-order-marks-at-read-boundaries.md`).
 */
export const CSV_BOM = '\ufeff';

function flattenObject(obj: unknown, prefix = '', flattenArrays = false): Record<string, unknown> {
  // No prototype, so a field named `__proto__` is a column like any other.
  const flattened: Record<string, unknown> = Object.create(null);

  if (obj === null || obj === undefined) return flattened;
  if (typeof obj !== 'object') return { [prefix || 'value']: obj };

  for (const [key, value] of Object.entries(obj)) {
    const newKey = prefix ? `${prefix}.${key}` : key;
    if (value === null || value === undefined) {
      flattened[newKey] = value;
    } else if (value instanceof Date) {
      flattened[newKey] = value.toISOString();
    } else if (Array.isArray(value)) {
      if (flattenArrays) {
        value.forEach((item, index) => {
          if (typeof item === 'object' && item !== null) {
            Object.assign(flattened, flattenObject(item, `${newKey}[${index}]`, flattenArrays));
          } else {
            flattened[`${newKey}[${index}]`] = item;
          }
        });
      } else {
        flattened[newKey] = JSON.stringify(value);
      }
    } else if (typeof value === 'object') {
      if (isBsonValue(value)) {
        flattened[newKey] = (value as { toString(): string }).toString();
      } else {
        Object.assign(flattened, flattenObject(value, newKey, flattenArrays));
      }
    } else {
      flattened[newKey] = value;
    }
  }

  return flattened;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const reason = signal.reason;
    if (reason instanceof Error) throw reason;
    throw new DOMException('Export aborted', 'AbortError');
  }
}

/** Returns the head stream the caller writes into: the gzip stream when compressing. */
export function buildOutputStream(
  filePath: string,
  compress: boolean
): { head: NodeJS.WritableStream; finalFlush: WriteStream } {
  const fileStream = createWriteStream(filePath);
  if (!compress) return { head: fileStream, finalFlush: fileStream };
  const gzip = createGzip();
  gzip.on('error', (err) => fileStream.destroy(err));
  gzip.pipe(fileStream);
  return { head: gzip, finalFlush: fileStream };
}

/** Check the signal first, so a cancel reports as a cancel rather than `ERR_STREAM_DESTROYED`. */
function assertWritable(stream: NodeJS.WritableStream, signal?: AbortSignal): void {
  throwIfAborted(signal);
  const state = stream as unknown as { destroyed?: boolean; writableEnded?: boolean };
  if (state.destroyed || state.writableEnded) {
    throw new Error('The export stream closed before the last document was written');
  }
}

/**
 * Destroy with an error listener first: a queued write can raise `ERR_STREAM_DESTROYED` afterwards
 * on Linux.
 */
export function tearDownStreams(streams: NodeJS.WritableStream[]): void {
  for (const stream of new Set(streams)) {
    stream.on('error', ignoreTeardownError);
    (stream as unknown as { destroy?: () => void }).destroy?.();
  }
}

function ignoreTeardownError(): void {
  // The export already failed and reports its own cause. See `tearDownStreams`.
}

/** Wait for `drain` when `write()` answers `false`, or the export queues in memory. */
export function writeChunk(
  stream: NodeJS.WritableStream,
  chunk: string,
  signal?: AbortSignal
): void | Promise<void> {
  assertWritable(stream, signal);
  if (stream.write(chunk)) return;
  return new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      stream.off('error', onError);
      resolve();
    };
    const onError = (err: Error) => {
      stream.off('drain', onDrain);
      reject(err);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

/** Resolve on `close`: under Bun, `finish` fires with bytes still in flight. */
export function awaitFileClosed(stream: NodeJS.WritableStream): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((stream as unknown as { closed?: boolean }).closed) {
      resolve();
      return;
    }
    stream.once('close', () => resolve());
    stream.once('error', reject);
  });
}

export function awaitStreamClose(stream: NodeJS.WritableStream): Promise<void> {
  return new Promise((resolve) => {
    if ((stream as unknown as { closed?: boolean }).closed) {
      resolve();
      return;
    }
    stream.once('close', () => resolve());
  });
}

export async function writeJSONFromIterable(
  iter: AsyncIterable<unknown> | Iterable<unknown>,
  opts: JSONWriteOptions
): Promise<{ documentCount: number }> {
  const ejsonMode = opts.ejsonMode ?? 'relaxed';
  const jsonFormat = opts.jsonFormat ?? 'array';
  const indent = opts.prettyPrint ? 2 : 0;
  const compress = opts.compress ?? false;
  const interval = opts.progressInterval ?? 100;

  const { head, finalFlush } = buildOutputStream(opts.filePath, compress);

  let documentCount = 0;
  try {
    if (jsonFormat === 'array') await writeChunk(head, '[\n', opts.signal);

    for await (const doc of iter as AsyncIterable<unknown>) {
      throwIfAborted(opts.signal);
      const ejsonDoc = serializeEjson(doc, { relaxed: ejsonMode === 'relaxed' });
      const jsonStr = JSON.stringify(ejsonDoc, null, indent);
      if (jsonFormat === 'array') {
        await writeChunk(head, documentCount > 0 ? `,\n${jsonStr}` : jsonStr, opts.signal);
      } else {
        await writeChunk(head, `${jsonStr}\n`, opts.signal);
      }
      documentCount++;
      if (opts.onProgress && documentCount % interval === 0) opts.onProgress(documentCount);
    }

    if (jsonFormat === 'array') await writeChunk(head, '\n]', opts.signal);
    head.end();
    await awaitFileClosed(finalFlush);
    if (opts.onProgress) opts.onProgress(documentCount);
    return { documentCount };
  } catch (err) {
    tearDownStreams([head, finalFlush]);
    await awaitStreamClose(finalFlush);
    throw err;
  }
}

/** Documents read before the columns are fixed; a key missed later goes to `droppedKeys`. */
export const HEADER_SAMPLE_SIZE = 1000;

/** One iterator for either flavour of input, so the sampler can pull from both the same way. */
function asIterator(
  iter: AsyncIterable<unknown> | Iterable<unknown>
): AsyncIterator<unknown> | Iterator<unknown> {
  const asAsync = (iter as AsyncIterable<unknown>)[Symbol.asyncIterator];
  if (typeof asAsync === 'function') return asAsync.call(iter);
  return (iter as Iterable<unknown>)[Symbol.iterator]();
}

/** The result of both tabular writers: how many rows, and what could not fit the header. */
export interface TabularWriteResult {
  documentCount: number;
  /** Field names seen after the header was fixed, so their values are NOT in the file. */
  droppedKeys: string[];
}

/** Cap on the reported dropped keys, so a pathological collection builds no huge list. */
const MAX_REPORTED_DROPPED_KEYS = 50;

/** In first-seen key order, so `_id` stays left. */
async function sampleHeader(
  iterator: AsyncIterator<unknown> | Iterator<unknown>,
  flatten: (doc: unknown) => Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ buffered: Record<string, unknown>[]; columns: string[]; exhausted: boolean }> {
  const buffered: Record<string, unknown>[] = [];
  const columns: string[] = [];
  const seen = new Set<string>();
  let exhausted = false;

  while (buffered.length < HEADER_SAMPLE_SIZE) {
    throwIfAborted(signal);
    const next = await iterator.next();
    if (next.done) {
      exhausted = true;
      break;
    }
    const flat = flatten(next.value);
    for (const key of Object.keys(flat)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
    buffered.push(flat);
  }

  return { buffered, columns, exhausted };
}

function recordDroppedKeys(
  flat: Record<string, unknown>,
  header: Set<string>,
  dropped: Set<string>
): void {
  if (dropped.size >= MAX_REPORTED_DROPPED_KEYS) return;
  for (const key of Object.keys(flat)) {
    if (!header.has(key)) {
      dropped.add(key);
      if (dropped.size >= MAX_REPORTED_DROPPED_KEYS) return;
    }
  }
}

export async function writeCSVFromIterable(
  iter: AsyncIterable<unknown> | Iterable<unknown>,
  opts: CSVWriteOptions
): Promise<TabularWriteResult> {
  const delimiter = opts.csvDelimiter ?? ',';
  const flattenArrays = opts.csvFlattenArrays ?? false;
  const compress = opts.compress ?? false;
  const interval = opts.progressInterval ?? 100;
  const flatten = (doc: unknown) => flattenObject(doc, '', flattenArrays);

  const iterator = asIterator(iter);
  const { buffered, columns, exhausted } = await sampleHeader(iterator, flatten, opts.signal);
  const header = new Set(columns);
  const dropped = new Set<string>();

  const stringify = await loadCsvStringify();
  const { head, finalFlush } = buildOutputStream(opts.filePath, compress);
  // Before the pipe, so it is the first thing in the stream. It goes to `head` rather than to
  // the file stream, so a `.csv.gz` carries the mark inside the gzip, where a reader finds it
  // after inflating, not in front of the gzip magic where it would corrupt the archive.
  if (opts.csvBom ?? true) head.write(CSV_BOM);
  const stringifier = stringify({
    header: true,
    // Given up front, from the union over the sample. Without it csv-stringify infers the
    // header from record one and every later field is written into no column at all.
    columns: columns.length > 0 ? columns : undefined,
    delimiter,
    cast: {
      date: (value) => value.toISOString(),
      object: (value) => JSON.stringify(value),
      ...(opts.csvEscapeFormulas ? { string: escapeFormula } : {})
    }
  });
  stringifier.pipe(head);

  /** Same backpressure contract as `writeChunk`, one record at a time. */
  const writeRow = (row: Record<string, unknown>): void | Promise<void> => {
    assertWritable(stringifier as unknown as NodeJS.WritableStream, opts.signal);
    if (stringifier.write(row)) return;
    return new Promise<void>((resolve, reject) => {
      const onDrain = () => {
        stringifier.off('error', onError);
        resolve();
      };
      const onError = (err: Error) => {
        stringifier.off('drain', onDrain);
        reject(err);
      };
      stringifier.once('drain', onDrain);
      stringifier.once('error', onError);
    });
  };

  let documentCount = 0;
  try {
    for (const flat of buffered) {
      // The buffered rows are the header sample, already read from the cursor. They still go
      // through the signal check: a cancel during `sampleHeader` must not write them out.
      throwIfAborted(opts.signal);
      await writeRow(flat);
      documentCount++;
      if (opts.onProgress && documentCount % interval === 0) opts.onProgress(documentCount);
    }
    if (!exhausted) {
      while (true) {
        throwIfAborted(opts.signal);
        const next = await iterator.next();
        if (next.done) break;
        const flat = flatten(next.value);
        recordDroppedKeys(flat, header, dropped);
        await writeRow(flat);
        documentCount++;
        if (opts.onProgress && documentCount % interval === 0) opts.onProgress(documentCount);
      }
    }
    stringifier.end();
    await awaitFileClosed(finalFlush);
    if (opts.onProgress) opts.onProgress(documentCount);
    return { documentCount, droppedKeys: [...dropped] };
  } catch (err) {
    tearDownStreams([stringifier as unknown as NodeJS.WritableStream, head, finalFlush]);
    await awaitStreamClose(finalFlush);
    throw err;
  }
}

export async function writeXLSXFromIterable(
  iter: AsyncIterable<unknown> | Iterable<unknown>,
  opts: XLSXWriteOptions
): Promise<TabularWriteResult> {
  const interval = opts.progressInterval ?? 100;
  const sheetName = opts.sheetName ?? 'Sheet1';
  const flatten = (doc: unknown) => flattenObject(doc, '', false);

  const iterator = asIterator(iter);
  const { buffered, columns, exhausted } = await sampleHeader(iterator, flatten, opts.signal);
  const header = new Set(columns);
  const dropped = new Set<string>();

  const ExcelJS = await loadExcelJS();
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: opts.filePath,
    useStyles: true
  });
  const worksheet = workbook.addWorksheet(sheetName);
  // Set once, from the union over the sample: a per-document header would only describe the
  // first row, and every field the rest introduced would land in no column.
  worksheet.columns = columns.map((header) => ({ header, width: 20 }));
  // By place, not by key: ExcelJS keeps its keys in a plain object, which has no `__proto__` key.
  const cellsOf = (flat: Record<string, unknown>) => columns.map((column) => flat[column]);

  let documentCount = 0;
  try {
    for (const flat of buffered) {
      worksheet.addRow(cellsOf(flat)).commit();
      documentCount++;
      if (opts.onProgress && documentCount % interval === 0) opts.onProgress(documentCount);
    }
    if (!exhausted) {
      while (true) {
        throwIfAborted(opts.signal);
        const next = await iterator.next();
        if (next.done) break;
        const flat = flatten(next.value);
        recordDroppedKeys(flat, header, dropped);
        worksheet.addRow(cellsOf(flat)).commit();
        documentCount++;
        if (opts.onProgress && documentCount % interval === 0) opts.onProgress(documentCount);
      }
    }
    await workbook.commit();
    // `commit()` resolves on the archive stream's `finish`, the same too-early signal
    // `awaitFileClosed` exists for, so wait for the file descriptor itself.
    const out = (workbook as unknown as { stream?: NodeJS.WritableStream }).stream;
    if (out) await awaitFileClosed(out);
    if (opts.onProgress) opts.onProgress(documentCount);
    return { documentCount, droppedKeys: [...dropped] };
  } catch (err) {
    try {
      await workbook.commit();
    } catch {
      // ignore commit error during abort/error path
    }
    throw err;
  }
}

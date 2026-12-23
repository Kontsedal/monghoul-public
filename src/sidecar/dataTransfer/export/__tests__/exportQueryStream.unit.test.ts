import { afterEach, describe, expect, it } from 'bun:test';
import {
  createWriteStream,
  existsSync,
  promises as fs,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ExportService } from '@sidecar/dataTransfer/export/exportService';
import { tearDownStreams } from '@sidecar/dataTransfer/export/exportWriters';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { QueryStream } from '@sidecar/providers/mongodb/script/streamFeature';
import { rejection } from '@tests/helpers/rejection';

const tempFiles: string[] = [];
function makeTempPath(ext: string): string {
  const file = path.join(tmpdir(), `export-stream-${Date.now()}-${Math.random()}.${ext}`);
  tempFiles.push(file);
  return file;
}

afterEach(async () => {
  for (const f of tempFiles.splice(0)) {
    try {
      await fs.unlink(f);
    } catch {}
  }
});

/**
 * A fake `mongodb.stream` handle: the documents a query yielded, with no MongoDB behind them, so
 * the writer orchestration, the progress and the cancel are tested alone. Turning a query's value
 * into a handle is the feature's job (`streamFeature.ts`), covered by
 * `tests/integration/providers/mongodb/streamFeature.integration.test.ts`.
 */
function fakeStream(
  documents: AsyncIterable<unknown> | Iterable<unknown>,
  collectionName?: string
): QueryStream {
  return { documents, collectionName, close: async () => {} };
}

function registerOperation(model: OperationsModel, operationId: string) {
  model.register(operationId, () => {}, {
    kind: 'export',
    title: 'Export query',
    progressDescription: 'starting',
    determinate: true
  });
}

describe('ExportService.exportQueryStream', () => {
  it('streams an array result to JSON file (NDJSON)', async () => {
    const filePath = makeTempPath('json');
    const ops = new OperationsModel();
    const exporter = new ExportService();
    const operationId = 'op-1';
    registerOperation(ops, operationId);

    const stream = fakeStream([{ a: 1 }, { a: 2 }, { a: 3 }], 'users');

    const result = await exporter.exportQueryStream({
      signal: new AbortController().signal,
      format: 'json',
      filePath,
      operationId,
      operationsModel: ops,
      stream,
      options: { jsonFormat: 'ndjson' }
    });

    expect(result.documentCount).toBe(3);
    const lines = readFileSync(filePath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!)).toEqual({ a: 1 });
    // The entry's outer operation completes the row; the export stops its progress at 99.
    expect(ops.operations.get(operationId)?.taskInfo.progress).toBe(99);
  });

  it('streams an async-iterable cursor result to CSV file', async () => {
    const filePath = makeTempPath('csv');
    const ops = new OperationsModel();
    const exporter = new ExportService();
    const operationId = 'op-2';
    registerOperation(ops, operationId);

    const stream = fakeStream(
      (async function* () {
        yield { a: 1, b: 'x' };
        yield { a: 2, b: 'y' };
      })()
    );

    const result = await exporter.exportQueryStream({
      signal: new AbortController().signal,
      format: 'csv',
      filePath,
      operationId,
      operationsModel: ops,
      stream
    });

    expect(result.documentCount).toBe(2);
    const content = readFileSync(filePath, 'utf8');
    expect(content.trim().split('\n')[0]).toBe('a,b');
    expect(content).toContain('1,x');
    expect(content).toContain('2,y');
  });

  it('updates progress as documents stream', async () => {
    const filePath = makeTempPath('json');
    const ops = new OperationsModel();
    const exporter = new ExportService();
    const operationId = 'op-3';
    registerOperation(ops, operationId);

    const seen: string[] = [];
    const origUpdate = ops.updateProgress.bind(ops);
    ops.updateProgress = (id, progress, desc) => {
      seen.push(`${progress}:${desc}`);
      origUpdate(id, progress, desc);
    };

    const stream = fakeStream(Array.from({ length: 250 }, (_, i) => ({ n: i })));

    await exporter.exportQueryStream({
      signal: new AbortController().signal,
      format: 'json',
      filePath,
      operationId,
      operationsModel: ops,
      stream,
      options: { jsonFormat: 'ndjson' }
    });

    // At least 2 indeterminate updates (every 100 docs) plus the final 99% one.
    const indeterminateCount = seen.filter((s) => s.startsWith('0:')).length;
    expect(indeterminateCount).toBeGreaterThanOrEqual(2);
    expect(seen[seen.length - 1]?.startsWith('99:')).toBe(true);
    expect(seen[seen.length - 1]).toContain('250');
  });

  it('aborts mid-stream and deletes the partial file when the signal aborts', async () => {
    const filePath = makeTempPath('json');
    const ops = new OperationsModel();
    const exporter = new ExportService();
    const operationId = 'op-5';
    registerOperation(ops, operationId);

    const controller = new AbortController();
    const slowIter = (async function* () {
      yield { a: 1 };
      // The user cancels between documents: the entry's outer operation aborts its signal.
      controller.abort(new DOMException('Export cancelled', 'AbortError'));
      // Yield a second document after the cancel: the writer must see the aborted signal and throw.
      yield { a: 2 };
    })();

    const stream = fakeStream(slowIter);

    const error = await rejection(
      exporter.exportQueryStream({
        signal: controller.signal,
        format: 'json',
        filePath,
        operationId,
        operationsModel: ops,
        stream,
        options: { jsonFormat: 'ndjson' }
      })
    );

    expect((error as Error).name).toBe('AbortError');
    // Partial file must be deleted.
    expect(existsSync(filePath)).toBe(false);
  });

  it('keeps the file at the chosen name when the query fails at its first document', async () => {
    const filePath = makeTempPath('csv');
    writeFileSync(filePath, 'old');
    const ops = new OperationsModel();
    registerOperation(ops, 'op-6');
    // biome-ignore lint/correctness/useYield: it fails before it yields a document.
    const broken = (async function* (): AsyncGenerator<{ a: number }> {
      throw new Error('no such stage');
    })();
    await rejection(
      new ExportService().exportQueryStream({
        signal: new AbortController().signal,
        format: 'csv',
        filePath,
        operationId: 'op-6',
        operationsModel: ops,
        stream: fakeStream(broken)
      })
    );
    // A stream that opens late would make the part file after its removal.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(readFileSync(filePath, 'utf8')).toBe('old');
    const beside = readdirSync(path.dirname(filePath)).filter((name) =>
      name.startsWith(`${path.basename(filePath)}.`)
    );
    expect(beside).toEqual([]);
  });

  /**
   * A failing export must report the thing that failed.
   *
   * The teardown destroys the writer's streams and rethrows whatever reached the catch, so a write
   * that lands after the destroy answers with Node's `ERR_STREAM_DESTROYED` and replaces the real
   * cause. An aggregation naming a bad stage would then fail with "Cannot call write after a stream
   * was destroyed". `assertWritable` checks before writing, so the first error stays the one
   * reported.
   */
  it('reports the query error, not the stream it tore down', async () => {
    const filePath = makeTempPath('csv');
    const ops = new OperationsModel();
    const exporter = new ExportService();
    const operationId = 'op-query-error';
    registerOperation(ops, operationId);

    const broken = (async function* () {
      yield { a: 1 };
      throw new Error("Unrecognized pipeline stage name: '$noSuchStage'");
    })();

    const error = await rejection<Error>(
      exporter.exportQueryStream({
        signal: new AbortController().signal,
        format: 'csv',
        filePath,
        operationId,
        operationsModel: ops,
        stream: fakeStream(broken),
        options: {}
      })
    );

    expect(error.message).toContain('$noSuchStage');
    expect(error.message).not.toContain('stream was destroyed');
  });

  /**
   * The same failure can arrive by another road: not a write of ours, which `assertWritable` stops,
   * but a write queued before the failure that lands after the destroy. Bun emits it as an
   * `'error'` event with no listener, and an unhandled error fails the case whatever the export
   * reported. It does not reproduce on Windows, so this pins the contract instead: after the
   * teardown, a late error on any stream has a listener.
   */
  it('gives every torn-down stream a listener, so a late write error is not unhandled', () => {
    const stream = createWriteStream(makeTempPath('json'));
    stream.write('[\n');
    tearDownStreams([stream, stream]);

    const late = Object.assign(new Error('Cannot call write after a stream was destroyed'), {
      code: 'ERR_STREAM_DESTROYED'
    });
    // An `emit('error')` with no listener throws on the spot, which is what Bun's late event was.
    expect(() => stream.emit('error', late)).not.toThrow();
    expect(stream.destroyed).toBe(true);
  });

  /**
   * The CSV writer buffers a header sample (`HEADER_SAMPLE_SIZE`) before it opens a stream. The
   * loop that writes those buffered rows out must check the signal too, or a cancel during the
   * sample writes the sample anyway and then fails on the next row.
   */
  it('reports a cancel during the CSV header sample as a cancel', async () => {
    const filePath = makeTempPath('csv');
    const ops = new OperationsModel();
    const exporter = new ExportService();
    const operationId = 'op-csv-cancel';
    registerOperation(ops, operationId);
    const controller = new AbortController();

    const cancelDuringSample = (async function* () {
      yield { a: 1, b: 2 };
      // Inside `sampleHeader`, which reads up to 1000 documents before anything is written.
      controller.abort(new DOMException('Export cancelled', 'AbortError'));
      yield { a: 3, b: 4 };
    })();

    const error = await rejection<Error>(
      exporter.exportQueryStream({
        signal: controller.signal,
        format: 'csv',
        filePath,
        operationId,
        operationsModel: ops,
        stream: fakeStream(cancelDuringSample),
        options: {}
      })
    );

    expect(error.name).toBe('AbortError');
    expect(error.message).not.toContain('stream was destroyed');
    expect(existsSync(filePath)).toBe(false);
  });

  it('streams to xlsx format', async () => {
    const filePath = makeTempPath('xlsx');
    const ops = new OperationsModel();
    const exporter = new ExportService();
    const operationId = 'op-6';
    registerOperation(ops, operationId);

    const stream = fakeStream([{ a: 1 }, { a: 2 }], 'samples');

    const result = await exporter.exportQueryStream({
      signal: new AbortController().signal,
      format: 'xlsx',
      filePath,
      operationId,
      operationsModel: ops,
      stream
    });
    expect(result.documentCount).toBe(2);
    const stat = await fs.stat(filePath);
    expect(stat.size).toBeGreaterThan(0);
  });

  it('writes an empty file when the iterable yields no documents', async () => {
    const filePath = makeTempPath('json');
    const ops = new OperationsModel();
    const exporter = new ExportService();
    const operationId = 'op-8';
    registerOperation(ops, operationId);

    const stream = fakeStream([]);

    const result = await exporter.exportQueryStream({
      signal: new AbortController().signal,
      format: 'json',
      filePath,
      operationId,
      operationsModel: ops,
      stream,
      options: { jsonFormat: 'array' }
    });
    expect(result.documentCount).toBe(0);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual([]);
  });
});

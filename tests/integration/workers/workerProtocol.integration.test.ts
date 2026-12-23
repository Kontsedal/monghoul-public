import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { WorkerData } from '@sidecar/dataTransfer/workers/workerProtocol';
import { createWorker } from '@sidecar/dataTransfer/workers/workerUtils';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The typed worker protocol through the real entry: the sidecar's own entry file runs as the
 * worker, as `getBundlePath()` names it in development.
 */
const ENTRY = resolve(process.cwd(), 'src/sidecar/index.ts');

describe('the worker entry', () => {
  it('refuses an invalid payload before any runner, and the job gets the field text', async () => {
    const errors: string[] = [];
    const error = await rejection(
      createWorker({
        workerPath: ENTRY,
        workerData: {
          workerType: 'exportCollection',
          taskId: 't',
          connection: {
            providerId: 'mongodb',
            connectionId: 'p1',
            configRevision: 1,
            nativeConfig: { uri: 'mongodb://localhost:1', options: {} }
          },
          collectionName: 'orders',
          filePath: resolve(process.cwd(), 'never-written.json'),
          format: 'json'
        } as unknown as WorkerData,
        onError: (text) => errors.push(text)
      })
    );
    expect((error as Error).message).toBe('Invalid exportCollection worker data: dbName');
    expect(errors).toEqual(['Invalid exportCollection worker data: dbName']);
  });

  it('refuses an unknown worker type with a typed error, not an exit code', async () => {
    const error = await rejection(
      createWorker({
        workerPath: ENTRY,
        workerData: { workerType: 'shredCollection', taskId: 't' } as unknown as WorkerData
      })
    );
    expect((error as Error).message).toBe('Unknown worker type');
  });

  it('refuses a payload with a missing or empty worker type through the entry', async () => {
    const texts: string[] = [];
    for (const workerType of [undefined, '', null, false]) {
      const error = await rejection(
        createWorker({ workerPath: ENTRY, workerData: { workerType, taskId: 't' } as never })
      );
      texts.push((error as Error).message);
    }
    expect(texts).toEqual(Array.from({ length: 4 }, () => 'Unknown worker type'));
  });

  it('ends the thread with exit code 1 after a refusal', async () => {
    const worker = new Worker(ENTRY, { workerData: { workerType: 'exportCollection' } });
    const code = await new Promise<number>((done) => worker.on('exit', done));
    expect(code).toBe(1);
  });
});

describe('the routes take what the workers take', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await createTestApp('worker-protocol-routes');
  });
  afterAll(() => app.cleanup());

  it('refuses a generate count that is not a whole number, and an unknown import type', async () => {
    const at = { connectionId: 'c', dbName: 'd', collectionName: 'c', operationId: 'o' };
    const codes = [
      await rejection(
        app.caller.generate.generateDataV2({ ...at, count: 1.5, documentConfig: { fields: [] } })
      ),
      await rejection(
        app.caller.import.importFromCSV({
          ...at,
          filePath: 'f.csv',
          typeMapping: { n: 'auto' }
        } as never)
      )
    ].map((error) => (error as { code?: string }).code);
    expect(codes).toEqual(['BAD_REQUEST', 'BAD_REQUEST']);
  });
});

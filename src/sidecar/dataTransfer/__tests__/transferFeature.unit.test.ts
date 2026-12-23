import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { TransferFeature } from '@sidecar/dataTransfer/transferFeature';
import type { WorkerOptions } from '@sidecar/dataTransfer/workers/workerUtils';
import type { FeatureContext } from '@sidecar/operations/outerOperation';
import { rejection } from '@tests/helpers/rejection';

/**
 * The `transfer` feature: it borrows its entry's operation. The targets open under the operation's
 * signal, each tunnel's close is a registered cleanup, a stop terminates the worker, and progress
 * and the success toast reach the operation's row.
 */

const profile = (id: string) =>
  ({
    id,
    name: id,
    databases: [],
    uri: `mongodb://${id}:27017`,
    configRevision: 2
  }) as ConnectionData;

function context(controller = new AbortController()) {
  const cleanups: (() => void | Promise<void>)[] = [];
  const value: FeatureContext = {
    operationId: 'op1',
    signal: controller.signal,
    owner: { kind: 'user' },
    registerResourceCleanup: (cleanup) => {
      cleanups.push(cleanup);
    }
  };
  return { value, cleanups, controller };
}

/** The collection cases use no database dependency. */
const NO_DATABASE_DEPS = {
  adminClients: {} as never,
  exportService: {} as never,
  importService: {} as never
};

type Spawned = WorkerOptions & { cancelled: boolean };

function setup(worker: (options: Spawned) => Promise<unknown>) {
  const events: string[] = [];
  const spawned: Spawned[] = [];
  const feature = new TransferFeature({
    workerTargets: {
      open: async (connection) => {
        events.push(`open ${connection.id}`);
        return {
          target: {
            providerId: 'mongodb',
            connectionId: connection.id,
            configRevision: 2,
            nativeConfig: { uri: `mongodb://127.0.0.1/${connection.id}`, options: {} }
          },
          close: async () => void events.push(`close ${connection.id}`)
        };
      }
    },
    rows: {
      updateProgress: (id, progress, description) =>
        void events.push(`progress ${id} ${progress} ${description}`),
      setOnSuccess: (id, onSuccess) => void events.push(`success ${id} ${onSuccess?.length ?? 0}`)
    },
    workerPath: () => 'worker.js',
    ...NO_DATABASE_DEPS,
    spawn: (async (options: WorkerOptions) => {
      const each = { ...options, cancelled: false };
      spawned.push(each);
      options.onSpawn?.(() => {
        each.cancelled = true;
      });
      return worker(each);
    }) as never
  });
  return { feature, events, spawned };
}

describe('the transfer feature', () => {
  it('opens both ends of a copy, registers their closes, and builds the payload from the targets', async () => {
    const { feature, events, spawned } = setup(async (options) => {
      options.onProgress?.(40, 'Copying');
      const result = { documentCount: 3 };
      options.onSuccess?.(result);
      return result;
    });
    const run = context();
    const result = await feature.copyCollection(
      profile('src'),
      profile('dst'),
      {
        sourceDbName: 'a',
        sourceCollectionName: 'x',
        targetDbName: 'b',
        targetCollectionName: 'y'
      },
      run.value
    );
    expect(result).toEqual({ documentCount: 3 });
    const payload = spawned[0]?.workerData as unknown as Record<string, { connectionId: string }>;
    expect([
      payload['sourceConnection']?.connectionId,
      payload['targetConnection']?.connectionId
    ]).toEqual(['src', 'dst']);
    expect(events).toEqual([
      'open src',
      'open dst',
      'progress op1 40 Copying',
      'success op1 3',
      'progress op1 99 Copy completed: 3 documents'
    ]);
    // The closes are the operation's cleanups: they run when it ends, whatever the outcome.
    for (const cleanup of run.cleanups.reverse()) await cleanup();
    expect(events.slice(-2)).toEqual(['close dst', 'close src']);
  });

  it('a stop terminates the running worker', async () => {
    let started: () => void = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { feature, spawned } = setup(
      (options) =>
        new Promise((_resolve, reject) => {
          started();
          const watch = setInterval(() => {
            if (options.cancelled) {
              clearInterval(watch);
              reject(new Error('cancelled'));
            }
          }, 5);
        })
    );
    const run = context();
    const job = rejection(
      feature.generate(profile('p'), { dbName: 'd', collectionName: 'c', count: 5 }, run.value)
    );
    await running;
    run.controller.abort(new Error('Operation cancelled'));
    await job;
    expect(spawned[0]?.cancelled).toBe(true);
  });

  it('a stop that lands while the target opens starts no worker', async () => {
    const run = context();
    const { feature, spawned } = setup(async () => ({}));
    run.controller.abort(new Error('Operation cancelled'));
    const error = await rejection(
      feature.exportCollection(
        profile('p'),
        { dbName: 'd', collectionName: 'c', filePath: 'f.json', format: 'json' },
        run.value
      )
    );
    expect([(error as Error).message, spawned.length, run.cleanups.length]).toEqual([
      'Operation cancelled',
      0,
      1
    ]);
  });

  it("a failure keeps the worker's details in its message, and a stop does not", async () => {
    const failing = (options: Spawned) => {
      options.onError?.('E11000 duplicate key', 'index: _id_');
      return Promise.reject(new Error('E11000 duplicate key'));
    };
    const { feature } = setup(failing);
    const failed = await rejection(
      feature.importCollection(
        profile('p'),
        { dbName: 'd', collectionName: 'c', filePath: 'f.json', format: 'json' },
        context().value
      )
    );
    expect((failed as Error).message).toBe('E11000 duplicate key: index: _id_');
    const stopped = context();
    const { feature: second } = setup((options) => {
      stopped.controller.abort(new Error('Operation cancelled'));
      return failing(options);
    });
    const error = await rejection(
      second.importCollection(
        profile('p'),
        { dbName: 'd', collectionName: 'c', filePath: 'f.json', format: 'json' },
        stopped.value
      )
    );
    expect((error as Error).message).toBe('E11000 duplicate key');
  });

  it('reads the bundle path before it opens a target', async () => {
    const feature = new TransferFeature({
      workerTargets: {
        open: async () => {
          throw new Error('opened a target');
        }
      },
      rows: { updateProgress: () => {}, setOnSuccess: () => {} },
      workerPath: () => {
        throw new Error('Bundle path not set');
      },
      ...NO_DATABASE_DEPS
    });
    const error = await rejection(
      feature.generate(
        profile('p'),
        { dbName: 'd', collectionName: 'c', count: 1 },
        context().value
      )
    );
    expect((error as Error).message).toBe('Bundle path not set');
  });

  it("caps a worker's progress at 99: only the outer operation completes the row", async () => {
    const { feature, events } = setup(async (options) => {
      options.onProgress?.(100, 'Copy completed');
      return { documentCount: 1 };
    });
    await feature.generate(
      profile('p'),
      { dbName: 'd', collectionName: 'c', count: 1 },
      context().value
    );
    expect(events).toContain('progress op1 99 Copy completed');
    expect(events.some((event) => event.startsWith('progress op1 100'))).toBe(false);
  });

  it('a finished worker leaves no stop listener on a shared signal', async () => {
    const { feature, spawned } = setup(async () => ({ generatedCount: 1 }));
    const shared = context();
    for (const collectionName of ['a', 'b']) {
      await feature.generate(profile('p'), { dbName: 'd', collectionName, count: 1 }, shared.value);
    }
    shared.controller.abort(new Error('Operation cancelled'));
    expect(spawned.map((each) => each.cancelled)).toEqual([false, false]);
  });

  it('a stop between collections ends a duplication before the next one', async () => {
    const copied: string[] = [];
    const released: string[] = [];
    const run = context();
    const client = {
      db: () => ({
        listCollections: () => ({ toArray: async () => [{ name: 'a' }, { name: 'b' }] }),
        collection: () => ({ listIndexes: () => ({ toArray: async () => [] }) }),
        createCollection: async () => {}
      })
    };
    const feature = new TransferFeature({
      workerTargets: { open: async () => ({}) as never },
      rows: { updateProgress: () => {}, setOnSuccess: () => {} },
      workerPath: () => 'worker.js',
      adminClients: {
        acquire: async (connection) => ({
          client: client as never,
          release: async () => void released.push(connection.id)
        })
      },
      exportService: {
        exportToCollection: async (_s, _sd, name) => {
          copied.push(name);
          // The stop lands while the first collection copies.
          run.controller.abort(new Error('Operation cancelled'));
          return { success: 1, failed: 0, totalProcessed: 1 };
        }
      },
      importService: {} as never
    });
    const error = await rejection(
      feature.duplicateDatabase(
        profile('src'),
        profile('dst'),
        { sourceDbName: 'a', targetDbName: 'b' },
        run.value
      )
    );
    expect([(error as Error).message, copied]).toEqual(['Operation cancelled', ['a']]);
    // Both leases are the operation's cleanups, so they close when it ends.
    for (const cleanup of run.cleanups.reverse()) await cleanup();
    expect(released).toEqual(['dst', 'src']);
  });

  it("a database export closes each collection's target when that collection ends", async () => {
    const events: string[] = [];
    const run = context();
    const client = {
      db: () => ({
        listCollections: () => ({ toArray: async () => [{ name: 'a' }, { name: 'b' }] })
      })
    };
    const feature = new TransferFeature({
      workerTargets: {
        open: async (connection) => {
          events.push('open');
          return {
            target: {
              providerId: 'mongodb',
              connectionId: connection.id,
              configRevision: 2,
              nativeConfig: { uri: 'mongodb://127.0.0.1', options: {} }
            },
            close: async () => void events.push('close')
          };
        }
      },
      rows: { updateProgress: () => {}, setOnSuccess: () => {} },
      workerPath: () => 'worker.js',
      adminClients: {
        acquire: async () => ({
          client: client as never,
          release: async () => void events.push('release')
        })
      },
      exportService: {} as never,
      importService: {} as never,
      spawn: (async (options: WorkerOptions) => {
        events.push('worker');
        writeFileSync((options.workerData as { filePath: string }).filePath, '[]');
        const result = { documentCount: 1 };
        options.onSuccess?.(result);
        return result;
      }) as never
    });
    const out = mkdtempSync(join(tmpdir(), 'monghoul-transfer-'));
    const result = await feature.exportDatabase(
      profile('src'),
      { dbName: 'd', dirPath: out, format: 'json' },
      run.value
    );
    expect(result).toEqual({ collectionsExported: 2, total: 2 });
    expect(readdirSync(out).sort()).toEqual(['a.json', 'b.json']);
    rmSync(out, { recursive: true });
    // Each target closed before the next collection opened its own, not at the end of the run.
    expect(events).toEqual(['open', 'worker', 'close', 'open', 'worker', 'close']);
    for (const cleanup of run.cleanups.reverse()) await cleanup();
    expect(events.at(-1)).toBe('release');
  });

  /** The chosen name of an export gets a whole file, or stays as it was. */
  describe('the file of a collection export', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'monghoul-transfer-'));
      writeFileSync(join(dir, 'orders.csv'), 'old');
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    const exportTo = (feature: TransferFeature, run: ReturnType<typeof context>) =>
      feature.exportCollection(
        profile('p'),
        { dbName: 'd', collectionName: 'orders', filePath: join(dir, 'orders.csv'), format: 'csv' },
        run.value
      );
    const fileOf = (options: Spawned) => (options.workerData as { filePath: string }).filePath;

    it('takes the chosen name when the worker is done', async () => {
      const { feature } = setup(async (options) => {
        writeFileSync(fileOf(options), 'new');
        return { documentCount: 1 };
      });
      await exportTo(feature, context());
      expect(readdirSync(dir)).toEqual(['orders.csv']);
      expect(readFileSync(join(dir, 'orders.csv'), 'utf8')).toBe('new');
    });

    it('a failed worker leaves no part, and the old file stays', async () => {
      const { feature } = setup(async (options) => {
        writeFileSync(fileOf(options), 'half');
        throw new Error('disk full');
      });
      const error = await rejection<Error>(exportTo(feature, context()));
      expect(error.message).toBe('disk full');
      expect(readdirSync(dir)).toEqual(['orders.csv']);
      expect(readFileSync(join(dir, 'orders.csv'), 'utf8')).toBe('old');
    });

    it('a stop leaves no part, and the old file stays', async () => {
      const run = context();
      const { feature } = setup(async (options) => {
        writeFileSync(fileOf(options), 'half');
        run.controller.abort(new Error('Operation cancelled'));
        throw new Error('cancelled');
      });
      await rejection(exportTo(feature, run));
      expect(readdirSync(dir)).toEqual(['orders.csv']);
      expect(readFileSync(join(dir, 'orders.csv'), 'utf8')).toBe('old');
    });
  });
});

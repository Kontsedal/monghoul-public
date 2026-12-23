import { describe, expect, it } from 'bun:test';
import { runWorker, type WorkerRunners } from '@sidecar/dataTransfer/workers/workerDispatch';
import {
  parseWorkerData,
  parseWorkerMessage,
  type WorkerMessage
} from '@sidecar/dataTransfer/workers/workerProtocol';

/**
 * The typed worker protocol: a payload is checked before any runner, a refusal names fields and
 * never values, and every failure is a typed `error` message.
 */

/** A worker target as `WorkerTargets.open` builds it: the password in `auth`, not the URI. */
const target = (aws?: { accessKeyId: string; secretAccessKey: string; sessionToken?: string }) => ({
  providerId: 'mongodb',
  connectionId: 'p1',
  configRevision: 3,
  nativeConfig: {
    uri: 'mongodb://db.example:27017',
    options: { auth: { username: 'admin', password: 'hunter2' }, directConnection: true },
    ...(aws ? { aws } : {})
  }
});

const PAYLOADS = {
  exportCollection: {
    workerType: 'exportCollection',
    taskId: 't',
    connection: target(),
    dbName: 'shop',
    collectionName: 'orders',
    filePath: '/tmp/o.json',
    format: 'json',
    options: { limit: 5, ejsonMode: 'relaxed', jsonFormat: 'ndjson', projection: { a: 1 } }
  },
  importCollection: {
    workerType: 'importCollection',
    taskId: 't',
    connection: target({ accessKeyId: 'a', secretAccessKey: 's', sessionToken: 't' }),
    dbName: 'shop',
    collectionName: 'orders',
    filePath: '/tmp/o.csv',
    format: 'csv',
    options: { writeStrategy: 'upsert', typeMapping: { n: 'number' }, columnMapping: { N: 'n' } }
  },
  generateData: {
    workerType: 'generateData',
    taskId: 't',
    connection: target(),
    dbName: 'shop',
    collectionName: 'orders',
    count: 10,
    documentConfig: {
      fields: [{ id: 'f1', name: 'n', type: 'number', enabled: true, nullProbability: 0 }]
    }
  },
  copyCollection: {
    workerType: 'copyCollection',
    taskId: 't',
    sourceConnection: target({ accessKeyId: 'sa', secretAccessKey: 'ss' }),
    targetConnection: target({ accessKeyId: 'ta', secretAccessKey: 'ts', sessionToken: 'tt' }),
    sourceDbName: 'shop',
    sourceCollectionName: 'orders',
    targetDbName: 'copy',
    targetCollectionName: 'orders',
    options: { writeMode: 'insertOnly', copyIndexes: true }
  }
} as const;

const refusal = (input: unknown): string => {
  try {
    parseWorkerData(input);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the payload was accepted');
};

describe('the worker payload', () => {
  it('accepts a payload of each worker type as it is', () => {
    for (const payload of Object.values(PAYLOADS)) {
      expect(parseWorkerData(payload) as unknown).toEqual(payload);
    }
  });

  it('names the invalid fields and never a value', () => {
    const { dbName: _dbName, ...noDb } = PAYLOADS.exportCollection;
    const text = refusal({ ...noDb, format: 'pdf' });
    expect(text).toBe('Invalid exportCollection worker data: dbName, format');
    expect(refusal({ ...PAYLOADS.generateData, count: 'ten' })).toBe(
      'Invalid generateData worker data: count'
    );
    expect(refusal({ ...PAYLOADS.copyCollection, options: { writeMode: 'replace' } })).toBe(
      'Invalid copyCollection worker data: options.writeMode'
    );
    for (const text of [
      refusal({ ...noDb }),
      refusal({ ...PAYLOADS.importCollection, format: 1 })
    ]) {
      expect(text).not.toContain('hunter2');
    }
  });

  it('shows a record key as <key>, because a user types it', () => {
    const secret = 'mongodb://u:hunter2@h';
    const text = refusal({
      ...PAYLOADS.importCollection,
      options: { typeMapping: { [secret]: 'auto' }, columnMapping: { [secret]: 1 } }
    });
    expect(text).toBe(
      'Invalid importCollection worker data: options.columnMapping.<key>, options.typeMapping.<key>'
    );
    expect(
      refusal({ ...PAYLOADS.exportCollection, options: { projection: { [secret]: 'yes' } } })
    ).toBe('Invalid exportCollection worker data: options.projection.<key>');
  });

  it('refuses a count that is not a whole number of at least one, and a malformed config', () => {
    for (const count of [1.5, 0]) {
      expect(refusal({ ...PAYLOADS.generateData, count })).toBe(
        'Invalid generateData worker data: count'
      );
    }
    expect(refusal({ ...PAYLOADS.generateData, documentConfig: { fields: 'n' } })).toBe(
      'Invalid generateData worker data: documentConfig.fields'
    );
  });

  it('refuses a target of another provider or with no URI', () => {
    const bad = { ...target(), providerId: 'postgresql', nativeConfig: { options: {} } };
    expect(refusal({ ...PAYLOADS.exportCollection, connection: bad })).toBe(
      'Invalid exportCollection worker data: connection.providerId, connection.nativeConfig.uri'
    );
  });

  it('refuses a payload with no known worker type', () => {
    for (const input of [undefined, null, {}, { workerType: 'toString' }, { workerType: 'nope' }]) {
      expect(refusal(input)).toBe('Unknown worker type');
    }
  });
});

describe('the worker message', () => {
  it('accepts the four kinds and nothing else', () => {
    const valid: WorkerMessage[] = [
      { type: 'progress', progress: 40, description: 'Reading' },
      // The acknowledged count of a write, and a batch with no answer yet.
      { type: 'written', count: 2000, inFlight: true },
      { type: 'success', result: { documentCount: 3 } },
      { type: 'error', error: 'boom', details: 'stack' }
    ];
    for (const message of valid) expect(parseWorkerMessage(message)).toEqual(message);
    for (const message of [
      { success: false, error: 'the fallback v1 posted' },
      { type: 'progress', progress: '40' },
      { type: 'written', count: -1, inFlight: false },
      { type: 'written', count: 3 },
      { type: 'done' },
      null
    ]) {
      expect(parseWorkerMessage(message)).toBeNull();
    }
  });
});

describe('runWorker', () => {
  function runners(seen: unknown[], throwIn?: keyof WorkerRunners): WorkerRunners {
    const runner = (name: keyof WorkerRunners) => async (data: unknown) => {
      seen.push([name, data]);
      if (throwIn === name) throw new Error('boom in the runner');
    };
    return {
      exportCollection: runner('exportCollection'),
      importCollection: runner('importCollection'),
      generateData: runner('generateData'),
      copyCollection: runner('copyCollection')
    };
  }

  it('runs the runner of the payload type with the checked payload', async () => {
    for (const [name, payload] of Object.entries(PAYLOADS)) {
      const seen: unknown[] = [];
      const posted: WorkerMessage[] = [];
      expect(await runWorker(payload, runners(seen), (m) => posted.push(m))).toBe(0);
      expect([seen, posted]).toEqual([[[name, payload]], []]);
    }
  });

  it('refuses an invalid payload with a typed error before any runner', async () => {
    const seen: unknown[] = [];
    const posted: WorkerMessage[] = [];
    const { filePath: _filePath, ...noPath } = PAYLOADS.importCollection;
    expect(await runWorker(noPath, runners(seen), (m) => posted.push(m))).toBe(1);
    expect([seen, posted]).toEqual([
      [],
      [{ type: 'error', error: 'Invalid importCollection worker data: filePath' }]
    ]);
  });

  it('reports a throw that escaped the runner as a typed error', async () => {
    const posted: WorkerMessage[] = [];
    const code = await runWorker(PAYLOADS.copyCollection, runners([], 'copyCollection'), (m) =>
      posted.push(m)
    );
    expect([code, posted]).toEqual([1, [{ type: 'error', error: 'boom in the runner' }]]);
  });
});

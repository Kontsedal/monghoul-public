import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { promises as fs } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ImportService } from '@sidecar/dataTransfer/import/importService';
import type { ImportOptions } from '@sidecar/dataTransfer/workers/workerProtocol';
import { rejection } from '@tests/helpers/rejection';

// Each case hands ImportService a fake client whose collection is in memory, so the cases exercise
// the parsing, batching and progress logic without a real database. The fake is passed in rather
// than installed with `mock.module`, which would leak into every later file of the same process.
let inserted: any[];
let deleteManyCalls: number;
let insertManyImpl: ((batch: any[], opts: any) => Promise<any>) | null;

function resetFake() {
  inserted = [];
  deleteManyCalls = 0;
  insertManyImpl = null;
}
resetFake();

const fakeCollection = {
  deleteMany: async () => {
    deleteManyCalls++;
    return { deletedCount: 0 };
  },
  insertMany: async (batch: any[], opts: any) => {
    if (insertManyImpl) return insertManyImpl(batch, opts);
    inserted.push(...batch);
    return { insertedCount: batch.length };
  }
};

const fakeClient = {
  connect: async () => {},
  db: () => ({ collection: () => fakeCollection }),
  close: async () => {}
};

function createOps() {
  const progress: Array<{ pct: number; msg: string }> = [];
  const op: { stopFn: () => void } = { stopFn: () => {} };
  const model = {
    operations: new Map<string, typeof op>([['op1', op]]),
    updateProgress: (_id: string, pct: number, msg: string) => {
      progress.push({ pct, msg });
    },
    // The real model's shape: replace the stop function in place, keeping the entry. The
    // already-cancelled immediate fire is the REAL model's concern (its own unit tests pin
    // it); this fake only has to hand the import its cancel flag.
    setStopFn: (id: string, stopFn: () => void) => {
      const entry = model.operations.get(id);
      if (entry) entry.stopFn = stopFn;
    }
  };
  return { model: model as any, progress, op };
}

const tempPaths: string[] = [];

async function folderOf(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'import-db-'));
  tempPaths.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(dir, name), content);
  }
  return dir;
}

const importFolder = (dir: string, options?: ImportOptions) =>
  new ImportService().importDatabase(CONN, 'db', dir, createOps().model, 'op1', 'json', options);

/** The in-process importers take a connected client the caller owns. */
const CONN = fakeClient as any;

beforeEach(() => {
  resetFake();
});

afterEach(async () => {
  for (const f of tempPaths.splice(0)) {
    try {
      await fs.rm(f, { recursive: true, force: true });
    } catch {}
  }
});

afterAll(async () => {
  mock.restore();
});

describe('ImportService.importDatabase', () => {
  const svc = new ImportService();

  it('imports every matching file in a directory and aggregates counts', async () => {
    const dir = path.join(tmpdir(), `import-db-${Date.now()}-${Math.random()}`);
    await fs.mkdir(dir, { recursive: true });
    tempPaths.push(dir);
    await fs.writeFile(path.join(dir, 'users.json'), JSON.stringify([{ a: 1 }, { a: 2 }]));
    await fs.writeFile(path.join(dir, 'orders.json'), JSON.stringify([{ b: 1 }]));

    const { model } = createOps();
    const result = await svc.importDatabase(CONN, 'db', dir, model, 'op1', 'json');

    expect(result.collections).toBe(2);
    expect(result.totalSuccess).toBe(3);
    expect(result.totalFailed).toBe(0);

    await fs.rm(dir, { recursive: true, force: true });
  });

  it('refuses a directory where two files name one collection, before any write', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'import-collide-'));
    tempPaths.push(dir);
    await fs.writeFile(path.join(dir, '%61.json'), '[{"n":1}]');
    await fs.writeFile(path.join(dir, 'a.json'), '[{"n":2}]');
    const { model } = createOps();
    const error = await rejection(
      svc.importDatabase(CONN, 'db', dir, model, 'op1', 'json', { writeStrategy: 'drop-insert' })
    );
    expect((error as Error).message).toBe('Files %61.json and a.json both name the collection a');
    expect([inserted.length, deleteManyCalls]).toEqual([0, 0]);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('takes the files in name order, whatever order the file system lists them in', async () => {
    // ext4 lists a directory unsorted and NTFS sorted, so the order has to come from the code.
    const dir = await folderOf({ 'a.json': '[]', '%61.json': '[]' });
    const listing = spyOn(fsp, 'readdir').mockResolvedValueOnce(['a.json', '%61.json'] as never);
    try {
      const error = await rejection(importFolder(dir, { writeStrategy: 'drop-insert' }));
      expect((error as Error).message).toBe('Files %61.json and a.json both name the collection a');
    } finally {
      listing.mockRestore();
    }
  });

  it('takes no folder for a file', async () => {
    const dir = await folderOf({ 'a.json': '[{"n":1}]' });
    await fs.mkdir(path.join(dir, 'old.json'));
    expect(await importFolder(dir)).toMatchObject({ collections: 1, filesFailed: 0 });
  });

  it('skips a file it cannot read, imports the others and names the first problem', async () => {
    const dir = await folderOf({ 'a.json.gz': 'not a gzip file', 'b.json': '[{"n":1},{"n":,}]' });
    const result = await importFolder(dir);
    expect(result).toMatchObject({
      collections: 1,
      filesFailed: 1,
      totalSuccess: 1,
      totalFailed: 1
    });
    expect(result.firstError).toStartWith('a.json: ');
  });

  it('fails when no file could be read, and names the reason', async () => {
    const error = await rejection(importFolder(await folderOf({ 'a.json.gz': 'not a gzip file' })));
    expect((error as Error).message).toStartWith('No file could be imported to its end. a.json: ');
  });

  it('empties no other collection after the server takes no more writes', async () => {
    insertManyImpl = async () => {
      throw Object.assign(new Error('connection closed'), {
        name: 'MongoBulkWriteError',
        writeErrors: []
      });
    };
    const dir = await folderOf({ 'a.json': '[{"n":1}]', 'b.json': '[{"n":1}]' });
    const error = await rejection(importFolder(dir, { writeStrategy: 'drop-insert' }));
    expect((error as Error).message).toBe('Failed to import a: connection closed');
    expect(deleteManyCalls).toBe(1);
  });
});

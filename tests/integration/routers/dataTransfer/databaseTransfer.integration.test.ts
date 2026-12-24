import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { OperationInfo } from '@shared/operations';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { activityRows, targetOf } from '@tests/helpers/app/activityRows';
import { activityOf } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const SOURCE_DB = 'monghoul_dbtransfer_src';
const TARGET_DB = 'monghoul_dbtransfer_dst';

/**
 * `connectionTree.exportDatabase` / `.duplicateDatabase` — the whole-database counterparts of the
 * single-collection transfers in `dataTransfer.integration.test.ts`. Both are fire-and-forget: the mutation
 * returns the moment the operation is registered and the real work happens in a detached async
 * IIFE, so every case here kicks the mutation off, waits on the operations registry, and then
 * checks the side effect for real — files on disk, documents and indexes in the target.
 *
 * The export fans out to the same export WORKER the single-collection path uses, so `setBundlePath`
 * points at the sidecar source entry exactly as `dataTransfer.integration.test.ts` does.
 */
describe('database transfer procedures', () => {
  let client: MongoClient;
  let app: TestApp;
  let connectionId: string;
  let unreachableConnectionId: string;
  let workDir: string;

  beforeAll(async () => {
    setBundlePath(resolve(process.cwd(), 'src/sidecar/index.ts'));

    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    workDir = mkdtempSync(join(tmpdir(), 'monghoul-dbtransfer-'));

    app = await createTestApp('database-transfer');
    connectionId = seedConnection(app, { name: 'db-transfer-conn', uri: URI });
    // Port 27098 has nothing on it; the short timeouts keep the failure cases quick.
    unreachableConnectionId = seedConnection(app, {
      name: 'db-transfer-unreachable',
      uri: 'mongodb://localhost:27098/?serverSelectionTimeoutMS=500&connectTimeoutMS=500'
    });

    await client
      .db(SOURCE_DB)
      .dropDatabase()
      .catch(() => {});
    await client
      .db(TARGET_DB)
      .dropDatabase()
      .catch(() => {});
  });

  afterAll(async () => {
    await app?.cleanup();
    await client
      .db(SOURCE_DB)
      .dropDatabase()
      .catch(() => {});
    await client
      .db(TARGET_DB)
      .dropDatabase()
      .catch(() => {});
    await client.close();
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {}
  });

  let counter = 0;
  function nextOperationId(label: string): string {
    counter += 1;
    return `op-${label}-${counter}`;
  }

  /** See `dataTransfer.integration.test.ts` — a settled row lingers, then disappears; both are terminal. */
  async function waitForOperation(operationId: string, timeoutMs = 30_000): Promise<OperationInfo> {
    const deadline = Date.now() + timeoutMs;
    let lastSeen: OperationInfo | undefined;

    while (Date.now() < deadline) {
      const operations = await app.caller.operations.listOperations();
      const current = operations.find((o) => o.id === operationId);

      if (current) {
        lastSeen = current;
        if (current.status !== 'running') return current;
      } else if (lastSeen) {
        return lastSeen;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(
      `Operation ${operationId} did not settle in ${timeoutMs}ms (last seen: ${JSON.stringify(lastSeen)})`
    );
  }

  /** A fresh export directory per case, so one case's files never answer another's assertion. */
  function freshDir(label: string): string {
    counter += 1;
    const dir = join(workDir, `${label}-${counter}`);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  async function seedSourceCollections(prefix: string): Promise<{ a: string; b: string }> {
    const a = `${prefix}_alpha`;
    const b = `${prefix}_beta`;
    await client
      .db(SOURCE_DB)
      .collection(a)
      .insertMany([
        { n: 1, tag: 'x' },
        { n: 2, tag: 'y' }
      ] as never[]);
    await client
      .db(SOURCE_DB)
      .collection(b)
      .insertMany([{ n: 3, tag: 'z' }] as never[]);
    return { a, b };
  }

  // exportDatabase

  describe('exportDatabase', () => {
    it('writes one JSON file per collection and settles as completed', async () => {
      const { a, b } = await seedSourceCollections('exp_json');
      const dirPath = freshDir('exp-json');
      const operationId = nextOperationId('exp-json');

      await app.caller.connectionTree.exportDatabase({
        connectionId,
        dbName: SOURCE_DB,
        grant: app.grant(dirPath, 'directory'),
        operationId,
        format: 'json',
        collections: [a, b]
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('completed');

      const files = readdirSync(dirPath).sort();
      expect(files).toEqual([`${a}.json`, `${b}.json`]);

      const alpha = JSON.parse(readFileSync(join(dirPath, `${a}.json`), 'utf8')) as Array<{
        n: number;
      }>;
      expect(alpha.map((d) => d.n).sort()).toEqual([1, 2]);
    });

    it('exports only the collections it was given', async () => {
      const { a } = await seedSourceCollections('exp_subset');
      const dirPath = freshDir('exp-subset');
      const operationId = nextOperationId('exp-subset');

      await app.caller.connectionTree.exportDatabase({
        connectionId,
        dbName: SOURCE_DB,
        grant: app.grant(dirPath, 'directory'),
        operationId,
        format: 'json',
        collections: [a]
      });

      await waitForOperation(operationId);
      expect(readdirSync(dirPath)).toEqual([`${a}.json`]);
    });

    it('writes CSV files when the CSV format is chosen', async () => {
      const { a } = await seedSourceCollections('exp_csv');
      const dirPath = freshDir('exp-csv');
      const operationId = nextOperationId('exp-csv');

      await app.caller.connectionTree.exportDatabase({
        connectionId,
        dbName: SOURCE_DB,
        grant: app.grant(dirPath, 'directory'),
        operationId,
        format: 'csv',
        collections: [a]
      });

      await waitForOperation(operationId);
      const csv = readFileSync(join(dirPath, `${a}.csv`), 'utf8');
      expect(csv.split(/\r?\n/)[0]).toContain('n');
      expect(csv).toContain('1');
    });

    it('records a success operation log naming the folder, not its path, and the format', async () => {
      const { a } = await seedSourceCollections('exp_log');
      const dirPath = freshDir('exp-log');
      const operationId = nextOperationId('exp-log');

      await app.caller.connectionTree.exportDatabase({
        connectionId,
        dbName: SOURCE_DB,
        grant: app.grant(dirPath, 'directory'),
        operationId,
        format: 'json',
        collections: [a]
      });
      await waitForOperation(operationId);

      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['transfer'],
        actions: ['export'],
        connectionId
      });
      // The row names the folder, never the path to it.
      const entry = logs.find((l) => l.transfer?.fileName === basename(dirPath));

      expect(entry).toBeDefined();
      expect(entry!.state).toBe('success');
      expect(targetOf(entry!).database).toBe(SOURCE_DB);
      // No value holds a separator: a folder name, never a path.
      expect(JSON.stringify(entry!.transfer)).not.toMatch(/[\\/]/);
      expect(activityOf(app.db, entry!.logId)).toMatchObject({
        category: 'transfer',
        action: 'export',
        source: 'sidebar',
        transfer: { format: 'json', fileName: basename(dirPath), collections: '1' }
      });
    });

    it('rejects an unknown connection before registering any work', async () => {
      await rejection(
        app.caller.connectionTree.exportDatabase({
          connectionId: 'does-not-exist',
          dbName: SOURCE_DB,
          grant: app.grant(freshDir('exp-missing'), 'directory'),
          operationId: nextOperationId('exp-missing'),
          format: 'json'
        })
      );
    });

    /**
     * The failure path calls `markAsFailed`, like every other producer of a long task, so the row
     * reaches `failed` and an error toast goes out. Progress at 0 with a failure text would leave
     * the run reading `running` with an empty bar until the removal timer took it, and the
     * operation LOG would be the only place a user could find out.
     */
    it('reports a failure as failed when the server cannot be reached, and logs it', async () => {
      const operationId = nextOperationId('exp-dead');

      await app.caller.connectionTree.exportDatabase({
        connectionId: unreachableConnectionId,
        dbName: SOURCE_DB,
        grant: app.grant(freshDir('exp-dead'), 'directory'),
        operationId,
        format: 'json'
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('failed');
      // `markAsFailed` prefixes `Failed:` and leaves `progress` where the work stopped rather
      // than zeroing it — for a connection that never opened, that is the 0 it started at.
      expect(operation.progressDescription).toContain('Failed:');

      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['transfer'],
        actions: ['export'],
        states: ['error'],
        connectionId: unreachableConnectionId
      });
      expect(logs.some((l) => (l.error?.message ?? '').length > 0)).toBe(true);
    });
  });

  // duplicateDatabase

  describe('duplicateDatabase', () => {
    it('copies every selected collection into the target database', async () => {
      const { a, b } = await seedSourceCollections('dup_all');
      const operationId = nextOperationId('dup-all');

      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: connectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: connectionId,
        targetDbName: TARGET_DB,
        operationId,
        collections: [a, b]
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('completed');

      const copiedA = await client.db(TARGET_DB).collection(a).find().toArray();
      const copiedB = await client.db(TARGET_DB).collection(b).find().toArray();
      expect(copiedA.map((d) => d['n']).sort()).toEqual([1, 2]);
      expect(copiedB.map((d) => d['n'])).toEqual([3]);
    });

    it('copies secondary indexes, including their unique flag', async () => {
      const { a } = await seedSourceCollections('dup_idx');
      await client.db(SOURCE_DB).collection(a).createIndex({ tag: 1 }, { name: 'tag_idx' });
      await client
        .db(SOURCE_DB)
        .collection(a)
        .createIndex({ n: 1 }, { name: 'n_unique', unique: true });

      const operationId = nextOperationId('dup-idx');
      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: connectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: connectionId,
        targetDbName: TARGET_DB,
        operationId,
        collections: [a]
      });
      await waitForOperation(operationId);

      const indexes = await client.db(TARGET_DB).collection(a).listIndexes().toArray();
      const byName = new Map(indexes.map((i) => [i['name'] as string, i]));

      expect(byName.has('tag_idx')).toBe(true);
      expect(byName.get('n_unique')?.['unique']).toBe(true);
      // `_id_` is created by the server, never copied.
      expect(indexes.filter((i) => i['name'] === '_id_')).toHaveLength(1);
    });

    /**
     * The validator, the cap and the collation are all `createCollection` options, and the copy's
     * own `insertMany` would create the target implicitly with server DEFAULTS: a duplicated
     * database would accept the writes the original refused and grow a capped collection without
     * bound. So the copy creates each target with `createCollectionOptionsFrom`, as the RENAME path
     * does.
     */
    it('carries the source collection options — validator, cap and collation', async () => {
      const validated = 'dup_opts_validated';
      const capped = 'dup_opts_capped';
      await client.db(SOURCE_DB).createCollection(validated, {
        validator: { $jsonSchema: { bsonType: 'object', required: ['name'] } },
        validationLevel: 'strict',
        validationAction: 'error',
        collation: { locale: 'en', strength: 2 }
      });
      await client
        .db(SOURCE_DB)
        .collection(validated)
        .insertOne({ name: 'ok' } as never);
      await client.db(SOURCE_DB).createCollection(capped, { capped: true, size: 4096, max: 5 });
      await client
        .db(SOURCE_DB)
        .collection(capped)
        .insertOne({ n: 1 } as never);

      const operationId = nextOperationId('dup-opts');
      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: connectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: connectionId,
        targetDbName: TARGET_DB,
        operationId,
        collections: [validated, capped]
      });
      expect((await waitForOperation(operationId)).status).toBe('completed');

      const infos = (await client.db(TARGET_DB).listCollections().toArray()) as Array<{
        name: string;
        options?: Record<string, any>;
      }>;
      const byName = new Map(infos.map((i) => [i.name, i.options ?? {}]));

      const validatedOptions = byName.get(validated) as Record<string, any>;
      expect(validatedOptions['validator']).toEqual({
        $jsonSchema: { bsonType: 'object', required: ['name'] }
      });
      expect(validatedOptions['validationAction']).toBe('error');
      // The server reports the collation it resolved (locale + a version we must not send back).
      expect(validatedOptions['collation']?.['locale']).toBe('en');

      const cappedOptions = byName.get(capped) as Record<string, any>;
      expect(cappedOptions['capped']).toBe(true);
      expect(cappedOptions['max']).toBe(5);

      // And the copy is REFUSED the write the original refuses, which is the whole point.
      const refused = await rejection(
        client
          .db(TARGET_DB)
          .collection(validated)
          .insertOne({ nope: true } as never)
      );
      expect(refused.message).toContain('validation');

      await client.db(SOURCE_DB).collection(validated).drop();
      await client.db(SOURCE_DB).collection(capped).drop();
    });

    /**
     * An empty collection reached the target only if something wrote to it, and nothing did —
     * so duplicating a database silently lost every collection that happened to be empty.
     */
    it('copies an empty collection, which a document-only copy never produced', async () => {
      const empty = 'dup_empty_coll';
      await client.db(SOURCE_DB).createCollection(empty);

      const operationId = nextOperationId('dup-empty');
      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: connectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: connectionId,
        targetDbName: TARGET_DB,
        operationId,
        collections: [empty]
      });
      expect((await waitForOperation(operationId)).status).toBe('completed');

      const names = (await client.db(TARGET_DB).listCollections().toArray()).map((c) => c.name);
      expect(names).toContain(empty);

      await client.db(SOURCE_DB).collection(empty).drop();
    });

    it('copies only the collections it was given', async () => {
      const { a, b } = await seedSourceCollections('dup_subset');
      const operationId = nextOperationId('dup-subset');

      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: connectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: connectionId,
        targetDbName: TARGET_DB,
        operationId,
        collections: [a]
      });
      await waitForOperation(operationId);

      const names = (await client.db(TARGET_DB).listCollections().toArray()).map((c) => c.name);
      expect(names).toContain(a);
      expect(names).not.toContain(b);
    });

    it('records a success operation log naming the target', async () => {
      const { a } = await seedSourceCollections('dup_log');
      const operationId = nextOperationId('dup-log');

      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: connectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: connectionId,
        targetDbName: TARGET_DB,
        operationId,
        collections: [a]
      });
      await waitForOperation(operationId);

      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['transfer'],
        actions: ['copy'],
        connectionId
      });
      const entry = logs.find((l) => l.transfer?.destination?.database === TARGET_DB);

      expect(entry).toBeDefined();
      expect(entry!.state).toBe('success');
      expect(targetOf(entry!).database).toBe(SOURCE_DB);
    });

    it('rejects an unknown source connection', async () => {
      await rejection(
        app.caller.connectionTree.duplicateDatabase({
          sourceConnectionId: 'does-not-exist',
          sourceDbName: SOURCE_DB,
          targetConnectionId: connectionId,
          targetDbName: TARGET_DB,
          operationId: nextOperationId('dup-missing-src')
        })
      );
    });

    it('rejects an unknown target connection', async () => {
      await rejection(
        app.caller.connectionTree.duplicateDatabase({
          sourceConnectionId: connectionId,
          sourceDbName: SOURCE_DB,
          targetConnectionId: 'does-not-exist',
          targetDbName: TARGET_DB,
          operationId: nextOperationId('dup-missing-dst')
        })
      );
    });

    /** Same fix as the export above — see that test's note. */
    it('reports a failure as failed when the source cannot be reached, and logs it', async () => {
      const operationId = nextOperationId('dup-dead');

      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: unreachableConnectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: connectionId,
        targetDbName: TARGET_DB,
        operationId
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('failed');
      expect(operation.progressDescription).toContain('Failed:');

      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['transfer'],
        actions: ['copy'],
        states: ['error'],
        connectionId: unreachableConnectionId
      });
      expect(logs.some((l) => (l.error?.message ?? '').length > 0)).toBe(true);
    });
  });

  // duplicateDatabase — cancellation

  describe('duplicateDatabase cancellation', () => {
    it('marks the operation row cancelled and stops copying', async () => {
      const { a, b } = await seedSourceCollections('dup_cancel');
      const operationId = nextOperationId('dup-cancel');

      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: connectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: connectionId,
        targetDbName: `${TARGET_DB}_cancelled`,
        operationId,
        collections: [a, b]
      });

      // The IIFE is still building its client, so the flag lands before the copy loop starts.
      const { stopped } = await app.caller.operations.cancelTask({ operationId });
      expect(stopped).toBe(true);

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('cancelled');

      const names = (await client.db(`${TARGET_DB}_cancelled`).listCollections().toArray()).map(
        (c) => c.name
      );
      expect(names).not.toContain(b);

      await client
        .db(`${TARGET_DB}_cancelled`)
        .dropDatabase()
        .catch(() => {});
    });

    /**
     * The completion progress and the `status: 'success'` log are written inside the `if
     * (!cancelled)` guard, so a duplication the user stopped does not file a success claiming every
     * collection was copied. The operation ROW is honest either way (`updateProgress` ignores a
     * cancelled row), but the operation-logs panel is the one the user reads afterwards.
     */
    it('files a cancelled operation log for a cancelled run', async () => {
      const { a } = await seedSourceCollections('dup_cancel_log');
      const targetDbName = `${TARGET_DB}_cancel_log`;
      const operationId = nextOperationId('dup-cancel-log');

      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: connectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: connectionId,
        targetDbName,
        operationId,
        collections: [a]
      });
      await app.caller.operations.cancelTask({ operationId });
      await waitForOperation(operationId);

      // Give the detached IIFE a beat to reach its logging tail.
      await new Promise((r) => setTimeout(r, 300));

      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['transfer'],
        actions: ['copy'],
        connectionId
      });
      const entry = logs.find((l) => l.transfer?.destination?.database === targetDbName);

      expect(entry).toBeDefined();
      expect(entry!.state).toBe('cancelled');
      // And it reports what it actually managed, not the whole selection.
      expect(Number(entry!.transfer?.collections)).toBeLessThanOrEqual(1);

      await client
        .db(targetDbName)
        .dropDatabase()
        .catch(() => {});
    });
  });

  // Write protection on the TARGET

  /**
   * A duplicate WRITES the target. The copy runs on the raw driver, so
   * `providers/mongodb/script/dbProxy/writeGuard.ts` (the query sandbox's proxy) never sees it, and this procedure
   * calls the guard itself, as the eight administration procedures in `connectionTree.ts` do.
   * Without it, a user could set a connection write-protected and copy a database into it from the
   * Export dialog without a word.
   */
  describe('a write-protected target', () => {
    let protectedConnectionId: string;

    beforeAll(() => {
      protectedConnectionId = seedConnection(app, {
        name: 'db-transfer-protected',
        uri: URI,
        writeProtection: { enabled: true }
      });
    });

    it('refuses the duplicate, before the operation is even registered', async () => {
      const { a } = await seedSourceCollections('dup_protected');
      const operationId = nextOperationId('dup-protected');

      const err = await rejection(
        app.caller.connectionTree.duplicateDatabase({
          sourceConnectionId: connectionId,
          sourceDbName: SOURCE_DB,
          targetConnectionId: protectedConnectionId,
          targetDbName: 'monghoul_dbtransfer_protected',
          operationId,
          collections: [a]
        })
      );

      // FORBIDDEN, not BAD_REQUEST: the renderer tells "you may not" from "that failed".
      expect((err as { code?: string }).code).toBe('FORBIDDEN');
      expect(String((err as Error).message)).toContain('write-protected');
      // Nothing was registered, so nothing shows in the operations tray for a refusal.
      expect(await app.caller.operations.listOperations()).not.toContainEqual(
        expect.objectContaining({ id: operationId })
      );
    });

    it('goes ahead once the user has confirmed', async () => {
      const { a } = await seedSourceCollections('dup_bypass');
      const targetDbName = 'monghoul_dbtransfer_bypass';
      const operationId = nextOperationId('dup-bypass');

      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: connectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: protectedConnectionId,
        targetDbName,
        operationId,
        collections: [a],
        bypassWriteProtection: true
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('completed');
      expect(await client.db(targetDbName).collection(a).countDocuments()).toBe(2);

      await client
        .db(targetDbName)
        .dropDatabase()
        .catch(() => {});
    });

    /**
     * The direction matters and is easy to get backwards. Copying a protected database OUT is
     * untouched — it writes nothing to the protected side, and "duplicate prod to a scratch name
     * before doing something risky" is the workflow this feature exists for.
     */
    it('says nothing about a protected SOURCE', async () => {
      const targetDbName = 'monghoul_dbtransfer_from_protected';
      const operationId = nextOperationId('dup-from-protected');
      await client.db(SOURCE_DB).collection('from_protected').insertOne({ n: 1 });

      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: protectedConnectionId,
        sourceDbName: SOURCE_DB,
        targetConnectionId: connectionId,
        targetDbName,
        operationId,
        collections: ['from_protected']
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('completed');

      await client
        .db(targetDbName)
        .dropDatabase()
        .catch(() => {});
    });
  });
});

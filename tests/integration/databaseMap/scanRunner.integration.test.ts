import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { NO_DEADLINE } from '@shared/databaseMap/databaseMap';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { DatabaseMapRepository } from '@sidecar/databaseMap/databaseMapRepository';
import {
  type CollectionFacts,
  ScanRun,
  type ScanSummary
} from '@sidecar/databaseMap/scan/scanRunner';
import { scanFromRow } from '@sidecar/databaseMap/scan/scanState';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * A scan over a slow link, against a real MongoDB, with a clock the test moves. Reading the size
 * and indexes of one collection (pass 1) takes 15 seconds, so 12 collections need 180 seconds,
 * and the 2-minute time limit stops the first run inside pass 1. Until 1.14.1 every Resume read
 * all 12 again, stopped at the same place, and never scanned one collection.
 */
const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const URI = `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'dbmap_resume';
const NAMES = Array.from({ length: 12 }, (_, i) => `c${String(i).padStart(2, '0')}`);
const READ_MS = 15_000;
const HOURS_10 = 10 * 3600 * 1000;

describe.skipIf(!UP)('Database Map scan: resume', () => {
  let app: TestApp;
  let repository: DatabaseMapRepository;
  let connection: ConnectionData;
  let clock = 0;

  beforeAll(async () => {
    const client = new MongoClient(URI);
    await client.connect();
    const db = client.db(DB);
    await db.dropDatabase();
    for (const [i, name] of NAMES.entries()) {
      await db.collection(name).insertMany([{ n: i }, { n: i + 1 }]);
    }
    await client.close();
  });

  afterAll(async () => {
    const client = new MongoClient(URI);
    await client.connect();
    await client.db(DB).dropDatabase();
    await client.close();
  });

  beforeEach(async () => {
    app = await createTestApp('database-map-resume');
    repository = new DatabaseMapRepository(app.db);
    const id = seedConnection(app, { name: 'plain', uri: URI });
    const found = await app.mcpModels.connectionsModel.getConnectionConfigById(id);
    if (!found) throw new Error('The seeded connection is missing');
    connection = found;
    clock = Date.parse('2026-10-03T08:00:00Z');
  });

  afterEach(async () => {
    await app.cleanup();
  });

  /**
   * One run, built from the stored row the way `DatabaseMapModel.beginScan` builds it. Returns the
   * collections pass 1 read in this run.
   */
  async function runOnce(input: { resume?: boolean; only?: string[]; deadlineSeconds?: number }) {
    const last = await repository.latestScan(connection.id, DB);
    const continuing =
      (input.resume || input.only) && last && last.status !== 'failed' ? last : null;
    const reads: string[] = [];
    const run: ScanRun = new ScanRun({
      connection,
      dbName: DB,
      options: { sampleSize: 100, deadlineSeconds: input.deadlineSeconds ?? 120, verify: true },
      deps: {
        repository,
        openClient: async () => {
          const client = new MongoClient(URI);
          await client.connect();
          return { client, release: () => client.close() };
        },
        storedSchemas: async () => new Map(),
        saveSchema: async (_name, commit) => ({
          fields: commit.fields,
          sampleSize: commit.sampleSize,
          analyzedAt: commit.sampledAt
        }),
        syncTree: async () => {},
        queryCode: async () => [],
        onChange: () => {
          const current = run.toScan().progress.current;
          if (current?.step === 'reading' && current.collection !== reads.at(-1)) {
            reads.push(current.collection);
            clock += READ_MS;
          }
        },
        now: () => clock,
        newId: () => crypto.randomUUID()
      },
      ...(continuing
        ? {
            resumeFrom: {
              id: continuing.id,
              startedAt: continuing.startedAt,
              done: continuing.checkpoint?.done ?? [],
              facts: (continuing.collections as Record<string, CollectionFacts> | null) ?? {},
              summary: continuing.summary as ScanSummary | null
            }
          }
        : {}),
      ...(input.only ? { only: input.only } : {})
    });
    if (continuing) {
      await repository.updateScan(run.id, { status: 'running', finishedAt: null }, clock);
    } else {
      await repository.insertScan(
        {
          id: run.id,
          connectionId: connection.id,
          dbName: DB,
          status: 'running',
          options: run.options,
          checkpoint: { done: [] },
          collections: {},
          summary: null,
          startedAt: run.startedAt,
          finishedAt: null
        },
        clock
      );
    }
    await run.run();
    const row = await repository.latestScan(connection.id, DB);
    if (!row) throw new Error('The scan row is missing');
    return { reads, row, scan: scanFromRow(row) };
  }

  it('carries on after a stop inside pass 1, and reads no collection twice', async () => {
    const first = await runOnce({});
    expect(first.reads).toEqual(NAMES.slice(0, 8));
    expect(first.scan.status).toBe('stopped');
    expect(first.scan.progress.collectionsDone).toBe(0);
    expect(first.scan.gaps.map((gap) => gap.kind)).toEqual(['deadline']);
    const facts = first.row.collections as Record<string, CollectionFacts>;
    // The time limit cut the read of c07, so only c00 to c06 count as read.
    expect(NAMES.filter((name) => facts[name]?.read)).toEqual(NAMES.slice(0, 7));
    const { c00 } = facts;
    expect(c00?.indexes).toEqual([{ keys: { _id: 1 }, unique: false }]);

    clock += HOURS_10;
    const second = await runOnce({ resume: true });
    expect(second.reads).toEqual(NAMES.slice(7));
    expect(second.scan.status).toBe('finished');
    expect(second.scan.id).toBe(first.scan.id);
    expect(second.row.checkpoint?.done).toHaveLength(NAMES.length);
    expect(second.scan.gaps).toEqual([]);
  });

  it('counts the time the scan ran, not the time it waited for Resume', async () => {
    const first = await runOnce({});
    expect(first.scan.elapsedMs).toBe(8 * READ_MS);

    clock += HOURS_10;
    const second = await runOnce({ resume: true });
    // The first run's 120 seconds, and 75 seconds to read the last 5 collections.
    expect(second.scan.elapsedMs).toBe(13 * READ_MS);
    expect(second.scan.startedAt).toBe(first.scan.startedAt);
  });

  it('reads only the chosen collection again when one collection is scanned', async () => {
    const full = await runOnce({ deadlineSeconds: NO_DEADLINE });
    expect(full.reads).toEqual(NAMES);
    expect(full.scan.status).toBe('finished');

    const one = await runOnce({ only: ['c03'] });
    expect(one.reads).toEqual(['c03']);
    expect(one.scan.status).toBe('finished');
    expect(one.row.checkpoint?.done).toHaveLength(NAMES.length);
  });
});

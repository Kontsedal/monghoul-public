import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { WriteReceiptPhase } from '@shared/providers/writeReceipts';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import {
  connections,
  providerCatalogScopes,
  providerDescriptions
} from '@sidecar/platform/storage/schema';
import { ClickhouseCatalogCache } from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogCache';
import { PostgresqlCatalogCache } from '@sidecar/providers/postgresql/contract/postgresqlCatalogCache';
import {
  createWriteReceipts,
  ProviderWriteReceiptsModel,
  type ReceiptRegistration,
  type ReceiptStep
} from '@sidecar/providers/writes/providerWriteReceiptsModel';
import { ProviderWriteReceiptsRepository } from '@sidecar/providers/writes/providerWriteReceiptsRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { eq } from 'drizzle-orm';

/**
 * The write receipts: registration before acceptance, compare-and-set transitions, terminal
 * outcomes that no older callback replaces, a failed receipt write that changes nothing, and a
 * receipt that outlives its profile.
 */

let store: ReturnType<typeof createTestDatabase>;
let clock: number;
let failOn: ReceiptStep | null;
let model: ProviderWriteReceiptsModel;

beforeEach(() => {
  store = createTestDatabase('write-receipts');
  const now = new Date();
  store.db
    .insert(connections)
    .values({ id: 'pg1', name: 'pg', uri: 'mongodb://unused', createdAt: now, updatedAt: now })
    .run();
  clock = 1_000;
  failOn = null;
  model = new ProviderWriteReceiptsModel(new ProviderWriteReceiptsRepository(store.db), {
    now: () => clock,
    fault: (step) => {
      if (step === failOn) throw new Error(`receipt write failed at ${step}`);
    }
  });
});
afterEach(() => {
  store.sqlite.close();
  cleanupTestDatabase(store.path);
});

const registration = (over: Partial<ReceiptRegistration> = {}): ReceiptRegistration => ({
  operationId: 'op-1',
  connectionId: 'pg1',
  providerId: 'postgresql',
  requestDigest: 'request-digest',
  submittedDigest: 'submitted-digest',
  modifiedByUser: false,
  requesterId: 'user',
  targetConnectionId: 'pg1',
  configRevision: 3,
  targetDatabase: 'shop',
  sourceTabId: 'tab-1',
  origin: 'user',
  ...over
});

describe('registration', () => {
  it('registers once; the same ID answers the stored receipt and overwrites nothing', () => {
    const first = model.register(registration());
    expect(first).toMatchObject({ registered: true, receipt: { phase: 'registered' } });
    clock = 2_000;
    const again = model.register(
      registration({ submittedDigest: 'other', requesterId: 'mcp', origin: 'mcp' })
    );
    expect(again).toMatchObject({
      registered: false,
      receipt: { submittedDigest: 'submitted-digest', requesterId: 'user', createdAt: 1_000 }
    });
    expect(model.get('op-1')).toEqual(first.receipt);
  });

  it("keeps an assistant's edited write as it came: the requester, the origin, both digests", () => {
    model.register(
      registration({
        operationId: 'op-mcp',
        requesterId: 'mcp',
        origin: 'mcp',
        modifiedByUser: true,
        sourceTabId: null
      })
    );
    expect(model.get('op-mcp')).toMatchObject({
      requesterId: 'mcp',
      origin: 'mcp',
      modifiedByUser: true,
      requestDigest: 'request-digest',
      submittedDigest: 'submitted-digest',
      sourceTabId: null,
      configRevision: 3
    });
  });

  it('a registration keeps no command and no count, and names a known requester', () => {
    const unchecked = {
      ...registration(),
      command: "UPDATE t SET card = '4111 1111 1111 1111'",
      affectedRows: 'not a count'
    } as ReceiptRegistration;
    model.register(unchecked);
    expect(model.get('op-1')).toMatchObject({ command: null, affectedRows: null });
    expect(() =>
      model.register(
        registration({
          operationId: 'op-2',
          requesterId: 'admin' as ReceiptRegistration['requesterId']
        })
      )
    ).toThrow('unknown requester');
    expect(model.get('op-2')).toBeNull();
    // A stored value that is neither reads as the less trusted principal.
    store.sqlite.run(
      "UPDATE provider_write_receipts SET requester_id = 'admin' WHERE operation_id = 'op-1'"
    );
    expect(model.get('op-1')?.requesterId).toBe('mcp');
  });

  it('a failed receipt write registers nothing', () => {
    failOn = 'register';
    expect(() => model.register(registration())).toThrow('receipt write failed at register');
    expect(model.get('op-1')).toBeNull();
  });
});

describe('the phases', () => {
  it('registered, executing, commit-pending, committed, with the command and the count', () => {
    model.register(registration());
    expect(model.markExecuting('op-1')).toBe(true);
    expect(model.markCommitPending('op-1')).toBe(true);
    clock = 5_000;
    expect(model.settle('op-1', 'committed', { command: 'UPDATE', affectedRows: '50000' })).toBe(
      true
    );
    expect(model.get('op-1')).toMatchObject({
      phase: 'committed',
      command: 'UPDATE',
      affectedRows: '50000',
      updatedAt: 5_000
    });
  });

  it('only commit-pending leads to a commit outcome; a move out of order changes nothing', () => {
    model.register(registration());
    // COMMIT needs commit-pending, and commit-pending needs executing.
    expect(model.markCommitPending('op-1')).toBe(false);
    expect(model.settle('op-1', 'committed')).toBe(false);
    expect(model.get('op-1')?.phase).toBe('registered');
    expect(model.markExecuting('op-1')).toBe(true);
    expect(model.markExecuting('op-1')).toBe(false);
    // A write that started cannot claim it never went out.
    expect(model.settle('op-1', 'not-dispatched')).toBe(false);
    expect(model.get('op-1')?.phase).toBe('executing');
  });

  it('a stop before dispatch is not-dispatched; a failed statement is rolled back', () => {
    model.register(registration());
    expect(model.settle('op-1', 'not-dispatched')).toBe(true);
    expect(model.markExecuting('op-1')).toBe(false);
    model.register(registration({ operationId: 'op-2' }));
    model.markExecuting('op-2');
    expect(model.settle('op-2', 'rolled-back')).toBe(true);
    expect(model.markCommitPending('op-2')).toBe(false);
  });

  it('a terminal outcome stands: the same outcome again is true, an older callback changes nothing', () => {
    model.register(registration());
    model.markExecuting('op-1');
    model.markCommitPending('op-1');
    expect(model.settle('op-1', 'committed', { command: 'DELETE', affectedRows: '3' })).toBe(true);
    expect(model.settle('op-1', 'committed')).toBe(true);
    expect(model.settle('op-1', 'unknown')).toBe(false);
    expect(model.settle('op-1', 'rolled-back')).toBe(false);
    expect(model.get('op-1')).toMatchObject({
      phase: 'committed',
      command: 'DELETE',
      affectedRows: '3'
    });
  });

  it('a failed compare-and-set before COMMIT stops it; a failed receipt write changes nothing', () => {
    model.register(registration());
    model.markExecuting('op-1');
    failOn = 'commit-pending';
    expect(() => model.markCommitPending('op-1')).toThrow();
    expect(model.get('op-1')?.phase).toBe('executing');
    failOn = null;
    // Another settle got there first: the commit intent does not apply.
    model.settle('op-1', 'rolled-back');
    expect(model.markCommitPending('op-1')).toBe(false);
  });

  // Redis commits when the server runs it, with no commit-pending.
  it.each(['postgresql', 'redis'])(
    'allows exactly the moves of the phase graph of %s, from every phase to every phase',
    (providerId) => {
      const phases: WriteReceiptPhase[] = [
        'registered',
        'executing',
        'commit-pending',
        'not-dispatched',
        'committed',
        'rolled-back',
        'unknown'
      ];
      const allowed = new Set([
        'registered>executing',
        'registered>not-dispatched',
        'executing>commit-pending',
        'executing>rolled-back',
        'executing>unknown',
        'commit-pending>committed',
        'commit-pending>rolled-back',
        'commit-pending>unknown',
        ...(providerId === 'redis' ? ['executing>committed'] : [])
      ]);
      const terminal = new Set(['not-dispatched', 'committed', 'rolled-back', 'unknown']);
      const path: Record<WriteReceiptPhase, WriteReceiptPhase[]> = {
        registered: [],
        executing: ['executing'],
        'commit-pending': ['executing', 'commit-pending'],
        'not-dispatched': ['not-dispatched'],
        committed: ['executing', 'commit-pending', 'committed'],
        'rolled-back': ['executing', 'rolled-back'],
        unknown: ['executing', 'unknown']
      };
      const moveTo = (id: string, to: WriteReceiptPhase): boolean =>
        to === 'executing'
          ? model.markExecuting(id)
          : to === 'commit-pending'
            ? model.markCommitPending(id)
            : to === 'registered'
              ? false
              : model.settle(id, to);
      let n = 0;
      for (const from of phases) {
        for (const to of phases) {
          const id = `op-graph-${++n}`;
          model.register(registration({ operationId: id, providerId }));
          for (const step of path[from]) expect(moveTo(id, step)).toBe(true);
          expect(model.get(id)?.phase).toBe(from);
          // The same terminal outcome again answers true and changes nothing.
          const expected = allowed.has(`${from}>${to}`) || (terminal.has(from) && from === to);
          expect([from, to, moveTo(id, to)]).toEqual([from, to, expected]);
          expect(model.get(id)?.phase).toBe(expected ? to : from);
        }
      }
    }
  );

  it('keeps a command tag and a decimal count only, never statement text', () => {
    model.register(registration());
    model.markExecuting('op-1');
    model.markCommitPending('op-1');
    model.settle('op-1', 'committed', {
      command: "UPDATE t SET a = 'secret'",
      affectedRows: '-1'
    });
    expect(model.get('op-1')).toMatchObject({ command: null, affectedRows: null });
    model.register(registration({ operationId: 'op-2' }));
    model.markExecuting('op-2');
    model.markCommitPending('op-2');
    model.settle('op-2', 'committed', {
      command: 'CREATE TABLE',
      affectedRows: '123456789012345678901234567890'
    });
    expect(model.get('op-2')).toMatchObject({
      command: 'CREATE TABLE',
      affectedRows: '123456789012345678901234567890'
    });
  });
});

describe('a Redis receipt has no commit-pending phase', () => {
  const redis = (operationId: string) =>
    registration({ operationId, providerId: 'redis', targetDatabase: '13' });

  it('a Redis receipt goes from executing to committed, with the name of a module command', () => {
    model.register(redis('op-r1'));
    expect(model.markExecuting('op-r1')).toBe(true);
    expect(model.settle('op-r1', 'committed', { command: 'JSON.SET' })).toBe(true);
    expect(model.get('op-r1')).toMatchObject({ phase: 'committed', command: 'JSON.SET' });
    // The same outcome again answers true; another outcome changes nothing.
    expect(model.settle('op-r1', 'committed')).toBe(true);
    expect(model.settle('op-r1', 'unknown')).toBe(false);
  });

  it('a SQL receipt of every engine still needs commit-pending before committed', () => {
    for (const providerId of ['postgresql', 'clickhouse', 'sqlite']) {
      const id = `op-${providerId}`;
      model.register(registration({ operationId: id, providerId }));
      model.markExecuting(id);
      expect([providerId, model.settle(id, 'committed')]).toEqual([providerId, false]);
      expect(model.get(id)?.phase).toBe('executing');
    }
  });

  it('a Redis receipt still cannot commit before it executes, and keeps no lower-case name', () => {
    model.register(redis('op-r2'));
    expect(model.settle('op-r2', 'committed')).toBe(false);
    expect(model.get('op-r2')?.phase).toBe('registered');
    model.markExecuting('op-r2');
    expect(model.settle('op-r2', 'committed', { command: 'json.set' })).toBe(true);
    expect(model.get('op-r2')?.command).toBeNull();
    model.register(redis('op-r3'));
    model.markExecuting('op-r3');
    expect(model.settle('op-r3', 'committed', { command: 'SET k secret' })).toBe(true);
    expect(model.get('op-r3')?.command).toBeNull();
  });

  it('a restart reads an executing Redis receipt as unknown, and marks nothing stale for it', () => {
    model.register(redis('op-r4'));
    model.markExecuting('op-r4');
    expect(model.recoverAfterRestart().map((r) => [r.operationId, r.phase])).toEqual([
      ['op-r4', 'unknown']
    ]);
    const db = store.db;
    const receipts = createWriteReceipts(db);
    receipts.register(redis('op-r5'));
    receipts.markExecuting('op-r5');
    expect(() => receipts.recoverAfterRestart()).not.toThrow();
    expect(receipts.get('op-r5')?.phase).toBe('unknown');
  });
});

describe('the lookups', () => {
  it('lists the unfinished receipts oldest first, and a target newest first', () => {
    for (const [id, at] of [
      ['op-a', 10],
      ['op-b', 20],
      ['op-c', 30],
      ['op-d', 40]
    ] as const) {
      clock = at;
      model.register(registration({ operationId: id }));
    }
    clock = 50;
    model.markExecuting('op-a');
    model.markExecuting('op-b');
    model.settle('op-b', 'rolled-back');
    model.settle('op-c', 'not-dispatched');
    expect(model.unfinished().map((r) => [r.operationId, r.phase])).toEqual([
      ['op-d', 'registered'],
      ['op-a', 'executing']
    ]);
    model.register(registration({ operationId: 'op-e', targetDatabase: 'analytics' }));
    expect(model.forTarget('pg1', 'shop', 3).map((r) => r.operationId)).toEqual([
      'op-d',
      'op-c',
      'op-b'
    ]);
  });

  it('a receipt outlives its profile: the link goes, the target stays', () => {
    model.register(registration());
    store.db.delete(connections).where(eq(connections.id, 'pg1')).run();
    expect(model.get('op-1')).toMatchObject({
      connectionId: null,
      targetConnectionId: 'pg1',
      targetDatabase: 'shop'
    });
    expect(model.forTarget('pg1', 'shop')).toHaveLength(1);
  });

  it('a receipt outlives the cleared logs', async () => {
    model.register(registration());
    store.sqlite.run(
      `INSERT INTO operation_logs (id, operation_type, duration_ms, status, created_at, operation_id)
       VALUES ('log-1', 'query', 5, 'success', 1000, 'op-1')`
    );
    await new OperationLogsRepository(store.db).clear();
    expect(store.sqlite.query('SELECT count(*) AS n FROM operation_logs').get()).toEqual({ n: 0 });
    expect(model.get('op-1')?.phase).toBe('registered');
  });

  it('the restart lookup reads the partial index with no sort', () => {
    const plan = (text: string, ...values: string[]) =>
      (store.sqlite.query(`EXPLAIN QUERY PLAN ${text}`).all(...values) as { detail: string }[]).map(
        (row) => row.detail
      );
    const repository = new ProviderWriteReceiptsRepository(store.db);
    const captured: string[] = [];
    /** The statement the repository sends: drizzle prepares each one on the store. */
    const sqlOf = (run: () => unknown) => {
      const prepare = store.sqlite.prepare.bind(store.sqlite);
      store.sqlite.prepare = ((text: string) => {
        captured.push(text);
        return prepare(text);
      }) as typeof store.sqlite.prepare;
      try {
        run();
      } finally {
        store.sqlite.prepare = prepare;
      }
      return captured.splice(0).find((text) => text.includes('provider_write_receipts')) ?? '';
    };
    const unfinished = sqlOf(() => repository.unfinished());
    expect(unfinished).toContain("phase IN ('registered', 'executing', 'commit-pending')");
    expect(plan(unfinished).join(' ')).toContain('idx_provider_write_receipts_unfinished');
    expect(plan(unfinished).join(' ')).not.toContain('TEMP B-TREE');
  });

  it('the indexes exist: the unfinished phases, the target and the profile link', () => {
    const indexes = store.sqlite
      .query(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'provider_write_receipts' AND sql IS NOT NULL ORDER BY name"
      )
      .all() as { name: string; sql: string }[];
    expect(indexes.map((index) => index.name)).toEqual([
      'idx_provider_write_receipts_connection',
      'idx_provider_write_receipts_target',
      'idx_provider_write_receipts_unfinished'
    ]);
    expect(indexes[2]?.sql).toContain(
      "WHERE phase IN ('registered', 'executing', 'commit-pending')"
    );
  });
});

describe('a receipt of a whole transaction', () => {
  it('keeps its flag; a restart reads an executing one as rolled back, a commit-pending one as unknown', () => {
    model.register(registration({ operationId: 'tx-run', transaction: true }));
    model.markExecuting('tx-run');
    model.register(registration({ operationId: 'tx-commit', transaction: true }));
    model.markExecuting('tx-commit');
    model.markCommitPending('tx-commit');
    model.register(registration({ operationId: 'one-write' }));
    model.markExecuting('one-write');
    expect(model.get('tx-run')?.transaction).toBe(true);
    expect(model.get('one-write')).not.toHaveProperty('transaction');
    const settled = model.recoverAfterRestart();
    expect(Object.fromEntries(settled.map((r) => [r.operationId, r.phase]))).toEqual({
      'tx-run': 'rolled-back',
      'tx-commit': 'unknown',
      'one-write': 'unknown'
    });
    expect(model.get('tx-run')?.phase).toBe('rolled-back');
  });
});

describe('a restart marks the catalog of an unknown write stale', () => {
  const seed = () => {
    const now = new Date();
    store.db
      .insert(connections)
      .values({ id: 'pg2', name: 'pg2', uri: 'mongodb://unused', createdAt: now, updatedAt: now })
      .run();
    for (const connectionId of ['pg1', 'pg2']) {
      store.db
        .insert(providerCatalogScopes)
        .values({
          connectionId,
          configRevision: 3,
          parentKey: '',
          filterKey: 'k',
          filter: '[1,[],false]',
          listingGeneration: 1,
          coverage: 'complete',
          observedAt: 1
        })
        .run();
      store.db
        .insert(providerDescriptions)
        .values({
          connectionId,
          locatorKey: 'l',
          providerId: 'postgresql',
          configRevision: 3,
          description: '{}',
          describedAt: 1
        })
        .run();
    }
  };
  const coverage = (connectionId: string) =>
    store.db
      .select()
      .from(providerCatalogScopes)
      .where(eq(providerCatalogScopes.connectionId, connectionId))
      .get()?.coverage;
  const described = (connectionId: string) =>
    store.db
      .select()
      .from(providerDescriptions)
      .where(eq(providerDescriptions.connectionId, connectionId))
      .all().length;

  it('an unknown write marks its profile stale and drops its Browse parts; nothing else', () => {
    seed();
    const receipts = createWriteReceipts(store.db);
    // pg1: a write that may have committed. pg2: one that was never sent.
    receipts.register(registration({ operationId: 'maybe' }));
    receipts.markExecuting('maybe');
    receipts.register(
      registration({ operationId: 'unsent', connectionId: 'pg2', targetConnectionId: 'pg2' })
    );
    expect(receipts.recoverAfterRestart().map((r) => r.phase)).toEqual([
      'unknown',
      'not-dispatched'
    ]);
    expect(coverage('pg1')).toBe('stale');
    expect(described('pg1')).toBe(0);
    expect(coverage('pg2')).toBe('complete');
    expect(described('pg2')).toBe(1);
  });

  it("marks through the receipt's engine's cache, so that engine's palette snapshot moves", () => {
    seed();
    const clickhouse = new ClickhouseCatalogCache(store.db);
    const postgresql = new PostgresqlCatalogCache(store.db);
    const before = { clickhouse: clickhouse.snapshot(), postgresql: postgresql.snapshot() };
    const receipts = createWriteReceipts(store.db);
    receipts.register(registration({ operationId: 'ch-write', providerId: 'clickhouse' }));
    receipts.markExecuting('ch-write');
    expect(receipts.recoverAfterRestart().map((r) => r.phase)).toEqual(['unknown']);
    expect(coverage('pg1')).toBe('stale');
    expect(clickhouse.snapshot()).not.toBe(before.clickhouse);
    expect(postgresql.snapshot()).toBe(before.postgresql);
  });

  it('a rolled-back transaction and a deleted profile mark nothing; a failed mark changes no outcome', () => {
    const heard: string[] = [];
    const own = new ProviderWriteReceiptsModel(new ProviderWriteReceiptsRepository(store.db), {
      onUnknown: (receipt) => {
        heard.push(receipt.operationId);
        throw new Error('the store failed');
      }
    });
    own.register(registration({ operationId: 'tx', transaction: true }));
    own.markExecuting('tx');
    own.register(registration({ operationId: 'w1' }));
    own.markExecuting('w1');
    own.register(registration({ operationId: 'w2', connectionId: null }));
    own.markExecuting('w2');
    expect(own.recoverAfterRestart().map((r) => [r.operationId, r.phase])).toEqual([
      ['tx', 'rolled-back'],
      ['w1', 'unknown'],
      ['w2', 'unknown']
    ]);
    expect(heard).toEqual(['w1']);
  });
});

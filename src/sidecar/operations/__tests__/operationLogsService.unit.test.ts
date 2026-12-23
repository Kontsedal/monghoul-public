import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { ACTIVITY_BOUNDS } from '@shared/activity';
import { toActivity } from '@sidecar/operations/activity/activityDecoder';
import { nativeRequestSchema } from '@sidecar/operations/activity/activitySchema';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import {
  type ActivityBegin,
  ActivityConflictError,
  endInterruptedLogs,
  OperationLogsService
} from '@sidecar/operations/operationLogsService';
import * as schema from '@sidecar/platform/storage/schema';
import { commandSecrets } from '@sidecar/providers/command/commandRedaction';
import { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { eq } from 'drizzle-orm';

/**
 * The log owner: an idempotent begin, one terminal compare-and-set, numbered and capped steps,
 * bounded fields, and the legacy columns that stay NULL.
 */

const { db, sqlite, path } = createTestDatabase('operation-logs-service');
const repository = new OperationLogsRepository(db);
const model = new OperationLogsModel(repository, new UIStateModel(new UIStateRepository(db)));
let clock = new Date('2026-10-15T10:00:00Z');
const owner = new OperationLogsService(repository.activity, repository, () => clock);

const row = (operationId: string) =>
  db
    .select()
    .from(schema.operationLogs)
    .where(eq(schema.operationLogs.operationId, operationId))
    .get();
const steps = (operationId: string) =>
  sqlite
    .query(
      'SELECT sequence, phase, outcome FROM operation_log_steps WHERE operation_id = ? ORDER BY sequence'
    )
    .all(operationId);

const BEGIN: ActivityBegin = {
  operationId: 'op-1',
  providerId: 'mongodb',
  category: 'query',
  action: 'execute',
  origin: 'user',
  source: 'editor',
  connectionId: 'c1',
  target: {
    kind: 'saved',
    version: 1,
    profileId: 'c1',
    configRevision: 2,
    label: 'Local',
    native: { providerId: 'mongodb', database: 'shop' }
  },
  request: {
    version: 1,
    providerId: 'mongodb',
    kind: 'javascript',
    database: 'shop',
    text: 'db.getSiblingDB("x"); connect("mongodb://admin:hunter2@h/")'
  }
};

beforeEach(() => {
  sqlite.exec('DELETE FROM operation_logs; DELETE FROM connections');
  sqlite.exec(
    "INSERT INTO connections (id, name, uri, created_at, updated_at) VALUES ('c1', 'Local', 'mongodb://h', 1, 1)"
  );
  clock = new Date('2026-10-15T10:00:00Z');
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('begin', () => {
  it('stores a running row of its identity, linked to the profile, the request redacted', () => {
    const { logId } = owner.begin(BEGIN);
    const stored = row('op-1')!;

    expect(stored.id).toBe(logId);
    expect(stored).toMatchObject({
      status: 'running',
      activityVersion: 1,
      providerId: 'mongodb',
      category: 'query',
      action: 'execute',
      origin: 'user',
      source: 'editor',
      connectionId: 'c1',
      parentOperationId: null,
      durationMs: null,
      finishedAt: null
    });
    expect(stored.startedAt?.toISOString()).toBe('2026-10-15T10:00:00.000Z');
    expect(stored.providerRequest).not.toContain('hunter2');
    expect(JSON.parse(stored.providerRequest ?? '{}')).toMatchObject({ database: 'shop' });
    expect(toActivity(stored)).toMatchObject({
      state: 'running',
      capture: { request: 'stored', response: 'unavailable' },
      targetSnapshot: BEGIN.target
    });
  });

  it('a new row leaves the legacy columns NULL', async () => {
    owner.begin(BEGIN);
    await owner.finish('op-1', { state: 'success', durationMs: 1, counts: { returned: '3' } });
    expect(row('op-1')).toMatchObject({
      operationType: null,
      connectionName: null,
      dbName: null,
      collectionName: null,
      queryCode: null,
      resultMetadata: null
    });
  });

  it('is idempotent on the operation ID, and refuses another identity under it', () => {
    const first = owner.begin(BEGIN);
    expect(owner.begin(BEGIN)).toEqual(first);
    expect(sqlite.query('SELECT count(*) AS n FROM operation_logs').get()).toEqual({ n: 1 });

    for (const other of [
      { action: 'apply', category: 'mutation' as const },
      { origin: 'mcp' as const },
      { source: 'mcp' as const },
      { providerId: 'postgresql' },
      { parentOperationId: 'op-parent' },
      { target: { ...BEGIN.target, profileId: 'c2' } as ActivityBegin['target'] }
    ]) {
      expect(() => owner.begin({ ...BEGIN, ...other })).toThrow(ActivityConflictError);
    }
  });

  it('stores a PostgreSQL request redacted and with no bind value', () => {
    owner.begin({
      ...BEGIN,
      providerId: 'postgresql',
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: null,
        text: "ALTER ROLE app PASSWORD 'hunter2'; CREATE USER u PASSWORD 'pa''ss9'; select dblink('host=h password=s3cret', 'x'), 'postgresql://u:pw9@h/db'",
        parameters: [{ typeOid: 25, text: 'bound secret' }]
      }
    });
    const stored = row('op-1')?.providerRequest ?? '';
    // `ss9` follows SQL's doubled quote inside the literal, so it is still the password.
    for (const secret of ['hunter2', 'ss9', 's3cret', 'pw9', 'bound secret'])
      expect(stored).not.toContain(secret);
    expect(JSON.parse(stored).parameters).toEqual([{ typeOid: 25, text: null }]);
  });

  it('a second begin with another profile link or target kind conflicts', () => {
    owner.begin(BEGIN);
    expect(() => owner.begin({ ...BEGIN, connectionId: 'c2' })).toThrow(ActivityConflictError);
    expect(() => owner.begin({ ...BEGIN, target: { kind: 'app', version: 1 } })).toThrow(
      ActivityConflictError
    );
    const test: ActivityBegin = {
      ...BEGIN,
      operationId: 'op-2',
      connectionId: null,
      target: { kind: 'unsaved-test', version: 1, providerId: 'mongodb', label: 'Draft' }
    };
    owner.begin(test);
    expect(() =>
      owner.begin({ ...test, target: { ...test.target, providerId: 'postgresql' } as never })
    ).toThrow(ActivityConflictError);
  });

  it('a profile that is gone gives no link, and the target keeps its ID', () => {
    owner.begin({
      ...BEGIN,
      connectionId: 'gone',
      target: { ...BEGIN.target, profileId: 'gone' } as ActivityBegin['target']
    });
    expect(row('op-1')?.connectionId).toBeNull();
    expect(toActivity(row('op-1')!).targetSnapshot).toMatchObject({ profileId: 'gone' });
  });

  it('refuses an unregistered category, action or source, and an invalid target', () => {
    for (const bad of [
      { category: 'cache' },
      { action: 'drop' },
      { source: 'palette' },
      { origin: 'robot' },
      { target: { kind: 'saved', version: 2, profileId: 'c1', label: 'x' } },
      { target: { kind: 'saved', version: 1, profileId: 'c1', label: 'x', password: 'p' } }
    ]) {
      expect(() => owner.begin({ ...BEGIN, ...bad } as never)).toThrow();
    }
    expect(sqlite.query('SELECT count(*) AS n FROM operation_logs').get()).toEqual({ n: 0 });
  });

  it('starts a row at an earlier start it is given, never at a later one', () => {
    owner.begin({ ...BEGIN, startedAt: clock.getTime() - 5000 });
    expect(row('op-1')?.startedAt?.getTime()).toBe(clock.getTime() - 5000);
    expect(row('op-1')?.createdAt?.getTime()).toBe(clock.getTime() - 5000);
    owner.begin({ ...BEGIN, operationId: 'op-2', startedAt: clock.getTime() + 5000 });
    expect(row('op-2')?.startedAt?.getTime()).toBe(clock.getTime());
  });

  it('cuts a long label to 256 bytes at a character boundary and says so', () => {
    const label = `${'a'.repeat(255)}é tail`;
    owner.begin({ ...BEGIN, target: { ...BEGIN.target, label } as ActivityBegin['target'] });
    const activity = toActivity(row('op-1')!);
    expect(activity.targetSnapshot.label).toBe('a'.repeat(255));
    expect(JSON.parse(row('op-1')?.activityMetadata ?? '{}')).toMatchObject({
      truncated: { label: true }
    });
  });
});

describe('finish', () => {
  it('ends the row once: a late end changes nothing', async () => {
    owner.begin(BEGIN);
    clock = new Date('2026-10-15T10:00:03Z');
    expect(
      await owner.finish('op-1', {
        state: 'success',
        durationMs: 2999.6,
        counts: { returned: '12' },
        response: [{ a: 1 }]
      })
    ).toBe(true);
    expect(
      await owner.finish('op-1', {
        state: 'cancelled',
        durationMs: 9,
        error: { code: 'OPERATION_CANCELLED', message: 'late' }
      })
    ).toBe(false);

    const stored = row('op-1')!;
    expect(stored).toMatchObject({ status: 'success', durationMs: 3000, error: null });
    expect(stored.finishedAt?.toISOString()).toBe('2026-10-15T10:00:03.000Z');
    expect(stored.queryResponse).toEqual([{ a: 1 }]);
    expect(toActivity(stored)).toMatchObject({
      state: 'success',
      counts: { returned: '12' },
      capture: { request: 'stored', response: 'stored' }
    });
    // The legacy column stays NULL.
    expect(stored.resultMetadata).toBeNull();
  });

  it("a SQL write's row keeps its command tag, its counts and its outcome for the list and the export", async () => {
    owner.begin({ ...BEGIN, providerId: 'postgresql', command: 'UPDATE' });
    await owner.finish('op-1', {
      state: 'unknown',
      durationMs: 5,
      counts: { returned: '0', affected: '3' },
      writeOutcome: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN', message: 'The COMMIT reply was lost' }
    });
    expect(toActivity(row('op-1')!)).toMatchObject({
      category: 'query',
      state: 'unknown',
      command: 'UPDATE',
      counts: { returned: '0', affected: '3' },
      writeOutcome: 'unknown'
    });
  });

  it('a row keeps each parameter name and no value, and its error hides the values', async () => {
    for (const [providerId, text, values, message] of [
      [
        'postgresql',
        'SELECT $1::int, $2::text',
        [
          { name: '1', typeOid: null, text: 'abc' },
          { name: '2', typeOid: null, text: 'secret-value' }
        ],
        'invalid input syntax for type integer: "abc"; Key (n)=(secret-value) already exists'
      ],
      [
        'clickhouse',
        'SELECT {a:String}',
        [{ name: 'a', typeOid: null, text: 'q7' }],
        "Cannot parse input: expected 'q7' at end"
      ]
    ] as const) {
      const operationId = `op-${providerId}`;
      owner.begin({
        ...BEGIN,
        operationId,
        providerId,
        request: {
          version: 1,
          providerId,
          kind: 'sql',
          database: 'shop',
          schema: null,
          text,
          parameters: values.map((value) => ({ ...value }))
        }
      } as never);
      const stored = JSON.parse(row(operationId)?.providerRequest ?? '{}');
      expect(stored.parameters).toEqual(
        values.map(({ name }) => ({ name, typeOid: null, text: null }))
      );
      await owner.finish(operationId, {
        state: 'error',
        durationMs: 1,
        error: { code: 'QUERY_FAILED', message }
      });
      const error = row(operationId)?.error ?? '';
      for (const { text: value } of values) expect(error).not.toContain(value);
      expect(error).toContain('[redacted]');
    }
  });

  it('redacts a credential in an error message', async () => {
    owner.begin(BEGIN);
    await owner.finish('op-1', {
      state: 'error',
      durationMs: 1,
      error: {
        code: 'QUERY_FAILED',
        message: 'auth failed for mongodb://admin:hunter2@h/ and postgres://a:b9@h'
      }
    });
    expect(row('op-1')?.error).not.toContain('hunter2');
    expect(row('op-1')?.error).not.toContain('b9@');
  });

  it("a ClickHouse row loses the credentials in its request and its error's echo", async () => {
    const text =
      "SELECT * FROM mysql('db:3306', 'shop', 't', 'app', 'Sup3rS3cret') WHERE x = 'keep'";
    owner.begin({
      ...BEGIN,
      providerId: 'clickhouse',
      request: {
        version: 1,
        providerId: 'clickhouse',
        kind: 'sql',
        database: 'events',
        schema: null,
        text,
        parameters: []
      }
    } as never);
    const stored = row('op-1')?.providerRequest ?? '';
    expect(stored).not.toContain('Sup3rS3cret');
    expect(stored).toContain("'keep'");
    // ClickHouse echoes the statement in its error ("In scope ...").
    await owner.finish('op-1', {
      state: 'error',
      durationMs: 1,
      error: { code: 'QUERY_FAILED', message: `Code: 1000. Connection refused: In scope ${text}.` }
    });
    expect(row('op-1')?.error).not.toContain('Sup3rS3cret');
  });

  it("hides a ClickHouse request's secrets in an error whose prose breaks the SQL rules", async () => {
    const text = "SELECT * FROM `mysql`('host','db','t','user','SECRET')";
    owner.begin({
      ...BEGIN,
      providerId: 'clickhouse',
      request: {
        version: 1,
        providerId: 'clickhouse',
        kind: 'sql',
        database: 'events',
        schema: null,
        text,
        parameters: []
      }
    } as never);
    expect(row('op-1')?.providerRequest ?? '').not.toContain('SECRET');
    await owner.finish('op-1', {
      state: 'error',
      durationMs: 1,
      error: {
        code: 'QUERY_FAILED',
        message: `Can't connect. In scope SELECT * FROM mysql('host','db','t','user','SECRET')`
      }
    });
    expect(row('op-1')?.error).not.toContain('SECRET');
    expect(row('op-1')?.error).toContain("Can't connect.");
  });

  it('hides a secret where a syntax error cuts its echo inside it', async () => {
    owner.begin({
      ...BEGIN,
      providerId: 'clickhouse',
      request: {
        version: 1,
        providerId: 'clickhouse',
        kind: 'sql',
        database: 'events',
        schema: null,
        text: "SELECT * FROM mysql('h', 'd', 't', 'u', 'TOPSECRETPASSWORD') WHERE",
        parameters: []
      }
    } as never);
    await owner.finish('op-1', {
      state: 'error',
      durationMs: 1,
      error: {
        code: 'QUERY_SYNTAX',
        message:
          "Code: 62. Syntax error: failed at position 70: SELECT * FROM mysql('h', 'd', 't', 'u', 'TOPSECRETPASSWOR..."
      }
    });
    expect(row('op-1')?.error).not.toContain('TOPSECRET');
  });

  it('keeps no folder of a local path in an error message', async () => {
    owner.begin(BEGIN);
    await owner.finish('op-1', {
      state: 'error',
      durationMs: 1,
      error: {
        code: 'OPERATION_FAILED',
        message: "ENOENT: no such file or directory, open 'C:\\Users\\me\\exports\\orders.json'"
      }
    });
    expect(row('op-1')?.error).toBe("ENOENT: no such file or directory, open 'orders.json'");
  });

  it("cuts a transfer's long file name and destination label to 256 bytes and stores the end", async () => {
    owner.begin({ ...BEGIN, category: 'transfer', action: 'export', source: 'sidebar' });
    const ended = await owner.finish('op-1', {
      state: 'success',
      durationMs: 1,
      transfer: {
        format: 'json',
        fileName: `${'\u{6587}'.repeat(90)}.json`,
        destination: { profileId: null, label: 'L'.repeat(300) }
      }
    });
    expect(ended).toBe(true);
    const activity = toActivity(row('op-1') as NonNullable<ReturnType<typeof row>>);
    expect(activity.state).toBe('success');
    expect(Buffer.byteLength(activity.transfer?.fileName ?? '', 'utf8')).toBeLessThanOrEqual(256);
    expect(activity.transfer?.fileName?.startsWith('\u{6587}')).toBe(true);
    expect(activity.transfer?.destination?.label).toBe('L'.repeat(256));
    expect(activity.truncated).toEqual({ label: true });
  });

  it('a profile that is gone leaves the legacy connection name NULL, as v1', () => {
    owner.begin({ ...BEGIN, target: { ...BEGIN.target, label: '' } as ActivityBegin['target'] });
    expect(row('op-1')?.connectionName).toBeNull();
  });

  it('ends a queued row, and keeps the label flag of begin', async () => {
    const label = `${'a'.repeat(300)}`;
    owner.begin({
      ...BEGIN,
      state: 'queued',
      target: { ...BEGIN.target, label } as ActivityBegin['target']
    });
    expect(await owner.finish('op-1', { state: 'cancelled', durationMs: 0 })).toBe(true);
    expect(toActivity(row('op-1')!)).toMatchObject({
      state: 'cancelled',
      truncated: { label: true }
    });
  });

  it('a missing row is not ended', async () => {
    expect(await owner.finish('op-none', { state: 'success', durationMs: 1 })).toBe(false);
  });

  it('ends a connection row whose stage is not in the list as `unknown`, and hides its secrets', async () => {
    owner.begin({
      operationId: 'connect:c1:a',
      providerId: 'mongodb',
      category: 'connection',
      action: 'open',
      origin: 'user',
      source: 'sidebar',
      connectionId: 'c1',
      target: { kind: 'saved', version: 1, profileId: 'c1', label: 'Local' },
      secrets: ['hunter2-pass']
    });
    expect(
      await owner.finish('connect:c1:a', {
        state: 'error',
        durationMs: 3,
        error: { code: 'CONNECT_FAILED', phase: 'handshake', message: 'refused hunter2-pass' }
      })
    ).toBe(true);
    const stored = row('connect:c1:a')!;
    expect(stored.status).toBe('error');
    expect(stored.error).not.toContain('hunter2-pass');
    expect(JSON.parse(stored.activityMetadata ?? '{}').error).toEqual({
      code: 'CONNECT_FAILED',
      phase: 'unknown'
    });
  });

  it('records the error code, the reason and a refined target, and bounds the message', async () => {
    owner.begin(BEGIN);
    const message = 'x'.repeat(ACTIVITY_BOUNDS.messageBytes + 10);
    await owner.finish('op-1', {
      state: 'cancelled',
      durationMs: 4,
      error: { code: 'OPERATION_CANCELLED', message },
      reason: 'superseded',
      responseCapture: 'suppressed',
      target: {
        ...BEGIN.target,
        native: { providerId: 'mongodb', database: 'shop', collection: 'orders' }
      } as ActivityBegin['target']
    });

    const stored = row('op-1')!;
    expect(stored.error?.length).toBe(ACTIVITY_BOUNDS.messageBytes);
    expect(toActivity(stored).targetSnapshot).toMatchObject({
      native: { database: 'shop', collection: 'orders' }
    });
    expect(stored.resultMetadata).toBeNull();
    expect(JSON.parse(stored.activityMetadata ?? '{}')).toMatchObject({
      error: { code: 'OPERATION_CANCELLED' },
      reason: 'superseded',
      truncated: { message: true },
      capture: { response: 'suppressed' }
    });
    expect(toActivity(stored).targetSnapshot).toMatchObject({
      native: { collection: 'orders' }
    });
  });

  it('caps a large response as the log setting says', async () => {
    await model.setResponseStorageConfig({ mode: 'full', maxSizeKb: 1 });
    owner.begin(BEGIN);
    await owner.finish('op-1', { state: 'success', durationMs: 1, response: 'y'.repeat(4096) });
    expect(row('op-1')?.queryResponse).toMatchObject({ _truncated: true });
    await model.setResponseStorageConfig({ mode: 'stripped', maxSizeKb: 10 });
  });

  it('prunes old terminal rows after an end, never the active ones', async () => {
    await model.setRetentionLimit(1);
    owner.begin({ ...BEGIN, operationId: 'op-a' });
    owner.begin({ ...BEGIN, operationId: 'op-b' });
    owner.begin({ ...BEGIN, operationId: 'op-c' });
    await owner.finish('op-a', { state: 'success', durationMs: 1 });
    clock = new Date('2026-10-15T10:00:05Z');
    await owner.finish('op-b', { state: 'success', durationMs: 1 });

    const ids = (
      sqlite.query('SELECT operation_id AS id FROM operation_logs ORDER BY id').all() as {
        id: string;
      }[]
    ).map((r) => r.id);
    // op-a and op-b began in the same second; one of them stays, and op-c is still running.
    expect(ids).toHaveLength(2);
    expect(ids).toContain('op-c');
    await model.setRetentionLimit(500);
  });
});

describe('phase', () => {
  it('numbers the steps in order and stores their fields', () => {
    owner.begin(BEGIN);
    expect(
      owner.phase('op-1', {
        phase: 'tcp',
        startedAt: 1,
        finishedAt: 2,
        outcome: 'success',
        metadata: { transport: 'ssh', attempt: 1 }
      })
    ).toBe('recorded');
    expect(owner.phase('op-1', { phase: 'auth', startedAt: 2 })).toBe('recorded');
    expect(steps('op-1')).toEqual([
      { sequence: 1, phase: 'tcp', outcome: 'success' },
      { sequence: 2, phase: 'auth', outcome: null }
    ]);
  });

  it('stores nothing past 64 steps and marks the parent stepsTruncated', () => {
    owner.begin(BEGIN);
    for (let n = 1; n <= ACTIVITY_BOUNDS.steps; n++) {
      expect(owner.phase('op-1', { phase: 'executing', startedAt: n })).toBe('recorded');
    }
    expect(owner.phase('op-1', { phase: 'cleanup', startedAt: 65 })).toBe('truncated');
    expect(steps('op-1')).toHaveLength(64);
    expect(toActivity(row('op-1')!).stepsTruncated).toBe(true);
  });

  it('the repository stores nothing past 32 KiB of step payload', () => {
    // The step schema keeps one step small, so the byte cap guards the repository itself.
    owner.begin(BEGIN);
    const big = JSON.stringify({ note: 'z'.repeat(20 * 1024) });
    const mark = (stored: string | null) => stored ?? '';
    const step = { phase: 'tcp', startedAt: 1, finishedAt: null, outcome: null, metadata: big };
    expect(repository.activity.insertStep('op-1', step, mark)).toBe('recorded');
    expect(repository.activity.insertStep('op-1', step, mark)).toBe('truncated');
    expect(steps('op-1')).toHaveLength(1);
  });

  it('the repository stores a payload of exactly 32 KiB', () => {
    owner.begin(BEGIN);
    const mark = (stored: string | null) => stored ?? '';
    // The phase `tcp` is 3 bytes, so phase and metadata together are the cap exactly.
    const exact = {
      phase: 'tcp',
      startedAt: 1,
      finishedAt: null,
      outcome: null,
      metadata: 'z'.repeat(ACTIVITY_BOUNDS.stepBytes - 3)
    };
    expect(repository.activity.insertStep('op-1', exact, mark)).toBe('recorded');
    expect(repository.activity.insertStep('op-1', { ...exact, metadata: null }, mark)).toBe(
      'truncated'
    );
  });

  it('refuses a phase, an outcome or step metadata outside the step schema', () => {
    owner.begin(BEGIN);
    for (const bad of [
      { phase: 'select', startedAt: 1 },
      { phase: 'tcp', startedAt: 1, outcome: 'ok' },
      { phase: 'tcp', startedAt: -1 },
      { phase: 'tcp', startedAt: 1, metadata: { sql: 'select 1' } },
      { phase: 'tcp', startedAt: 1, metadata: { code: 'lower case' } }
    ]) {
      expect(() => owner.phase('op-1', bad)).toThrow();
    }
    expect(steps('op-1')).toEqual([]);
  });

  it('a phase that marks stepsTruncated keeps the mark through a later end', async () => {
    owner.begin(BEGIN);
    for (let n = 0; n <= ACTIVITY_BOUNDS.steps; n++)
      owner.phase('op-1', { phase: 'tcp', startedAt: n });
    await owner.finish('op-1', { state: 'success', durationMs: 1 });
    expect(toActivity(row('op-1')!).stepsTruncated).toBe(true);
  });

  it('a step with no row stores nothing', () => {
    expect(owner.phase('op-none', { phase: 'tcp', startedAt: 1 })).toBe('no-parent');
    expect(sqlite.query('SELECT count(*) AS n FROM operation_log_steps').get()).toEqual({ n: 0 });
  });

  it('the steps go with their row', () => {
    owner.begin(BEGIN);
    owner.phase('op-1', { phase: 'tcp', startedAt: 1 });
    sqlite.exec("DELETE FROM operation_logs WHERE operation_id = 'op-1'");
    expect(sqlite.query('SELECT count(*) AS n FROM operation_log_steps').get()).toEqual({ n: 0 });
  });
});

describe('interruptActive (the startup sweep)', () => {
  it('ends every queued or running row interrupted, reason restart, with no duration', async () => {
    owner.begin(BEGIN);
    owner.begin({ ...BEGIN, operationId: 'op-q', state: 'queued' });
    owner.begin({ ...BEGIN, operationId: 'op-done' });
    owner.phase('op-1', { phase: 'executing', startedAt: 1 });
    await owner.finish('op-done', { state: 'success', durationMs: 7 });
    clock = new Date('2026-10-15T11:00:00Z');

    expect(owner.interruptActive()).toBe(2);

    for (const id of ['op-1', 'op-q']) {
      const activity = toActivity(row(id)!);
      expect(activity).toMatchObject({
        state: 'interrupted',
        durationMs: null,
        finishedAt: '2026-10-15T11:00:00.000Z'
      });
      expect(JSON.parse(row(id)!.activityMetadata ?? '{}').reason).toBe('restart');
    }
    // A terminal row and the steps stay as they were; nothing runs again.
    expect(toActivity(row('op-done')!)).toMatchObject({ state: 'success', durationMs: 7 });
    expect(steps('op-1')).toHaveLength(1);
    // An end after the sweep changes nothing: the first terminal state stands.
    expect(await owner.finish('op-1', { state: 'success', durationMs: 1 })).toBe(false);
    expect(owner.interruptActive()).toBe(0);
  });

  it('ends a row that sent a write with no receipt unknown, not interrupted', async () => {
    owner.begin(BEGIN);
    owner.begin({ ...BEGIN, operationId: 'op-read' });
    owner.begin({ ...BEGIN, operationId: 'op-wrote-done' });
    owner.markWriteSent('op-1');
    owner.markWriteSent('op-wrote-done');
    await owner.finish('op-wrote-done', { state: 'success', durationMs: 3 });
    // A row that already ended takes no mark.
    owner.markWriteSent('op-wrote-done');

    expect(owner.interruptActive()).toBe(2);

    const state = (id: string) => toActivity(row(id)!).state;
    const outcome = (id: string) => JSON.parse(row(id)!.activityMetadata ?? '{}').writeOutcome;
    expect([state('op-1'), outcome('op-1')]).toEqual(['unknown', 'unknown']);
    expect([state('op-read'), outcome('op-read')]).toEqual(['interrupted', undefined]);
    expect(state('op-wrote-done')).toBe('success');
  });

  it('keeps metadata it cannot decode as it is, and ends the row', () => {
    owner.begin(BEGIN);
    const newer = JSON.stringify({ version: 2, capture: { request: 'stored' }, extra: 1 });
    sqlite
      .query('UPDATE operation_logs SET activity_metadata = ? WHERE operation_id = ?')
      .run(newer, 'op-1');
    expect(owner.interruptActive()).toBe(1);
    expect(row('op-1')).toMatchObject({ status: 'interrupted', activityMetadata: newer });
  });

  it("a lost write's row ends as its receipt says, never as an ordinary error", () => {
    const phases: Record<string, string> = {
      'op-c': 'committed',
      'op-r': 'rolled-back',
      'op-reg': 'registered',
      'op-ex': 'executing',
      'op-cp': 'commit-pending'
    };
    for (const id of [...Object.keys(phases), 'op-read'])
      owner.begin({ ...BEGIN, operationId: id });
    endInterruptedLogs(owner, {
      get: (operationId) =>
        phases[operationId] ? { phase: phases[operationId] as 'committed' } : null
    });
    const state = (id: string) => toActivity(row(id)!).state;
    const outcome = (id: string) => JSON.parse(row(id)!.activityMetadata ?? '{}').writeOutcome;
    expect(state('op-c')).toBe('success');
    expect(outcome('op-c')).toBe('committed');
    expect(state('op-r')).toBe('error');
    expect(state('op-reg')).toBe('interrupted');
    expect(outcome('op-reg')).toBe('not-dispatched');
    // A write that started may have committed.
    for (const id of ['op-ex', 'op-cp']) {
      expect(state(id)).toBe('unknown');
      expect(outcome(id)).toBe('unknown');
    }
    // A run with no receipt is interrupted.
    expect(state('op-read')).toBe('interrupted');
    expect(outcome('op-read')).toBeUndefined();
  });

  it('the start runs the sweep and goes on when the store fails', () => {
    owner.begin(BEGIN);
    endInterruptedLogs(owner);
    expect(toActivity(row('op-1')!).state).toBe('interrupted');
    expect(() =>
      endInterruptedLogs({
        interruptActive: () => {
          throw new Error('database is locked');
        }
      })
    ).not.toThrow();
  });
});

describe("a command engine's request", () => {
  const command = {
    version: 1,
    providerId: 'redis',
    kind: 'command',
    database: '3',
    text: 'AUTH admin hunter2'
  } as const;

  it("keeps Redis's redacted text, never the typed one", () => {
    owner.begin({ ...BEGIN, providerId: 'redis', request: command } as never);
    const stored = JSON.parse(row('op-1')?.providerRequest ?? '{}');
    expect(stored).toEqual({ ...command, text: 'AUTH <hidden> <hidden>' });
    expect(row('op-1')?.providerRequest).not.toContain('hunter2');
  });

  it('hides the arguments a server error echoes, and keeps the error', async () => {
    owner.begin({
      ...BEGIN,
      providerId: 'redis',
      request: { ...command, text: 'AUHT default hunter2' }
    } as never);
    await owner.finish('op-1', {
      state: 'error',
      durationMs: 1,
      error: {
        code: 'QUERY_FAILED',
        message: "ERR unknown command 'AUHT', with args beginning with: 'default' 'hunter2'"
      }
    });
    const error = row('op-1')?.error ?? '';
    expect(error).not.toContain('hunter2');
    // The command name is a line's first token, so it is hidden too.
    expect(error).toStartWith('ERR unknown command ');
    expect(error).toContain(', with args beginning with: (not kept)');
  });

  it('a password alone on a line, and an echo Redis cut, keep no part of it', async () => {
    owner.begin({
      ...BEGIN,
      providerId: 'redis',
      request: { ...command, text: 'Tr0ub4dor&3\nSET k hunter2secret' }
    } as never);
    await owner.finish('op-1', {
      state: 'error',
      durationMs: 1,
      error: {
        code: 'QUERY_FAILED',
        message: "ERR unknown command 'Tr0ub4dor&3', with args beginning with: 'uuuu' 'hunte' "
      }
    });
    const error = row('op-1')?.error ?? '';
    expect(error).not.toContain('Tr0ub4dor&3');
    expect(error).not.toContain('hunte');
  });

  it('takes each quoted argument as one secret', () => {
    expect(commandSecrets('kv-test', 'SET k "pa ss\\"word"\nACL SETUSER bob on >s3cret')).toEqual([
      'SET',
      'pa ss"word',
      'ACL',
      'SETUSER',
      'bob',
      'on',
      '>s3cret'
    ]);
    expect(commandSecrets('kv-test', 'PING')).toEqual(['PING']);
    expect(commandSecrets('kv-test', 'k')).toEqual([]);
  });

  it("Redis's secrets are the arguments as the server reads them, and the guess", () => {
    // `\x70` is `p`: the server echoes `password`, which the guess alone never held.
    expect(commandSecrets('redis', 'AUTH bob "\\x70assword"')).toEqual([
      'AUTH',
      'bob',
      'password',
      // The guess drops a backslash in quotes and keeps the rest.
      'x70assword'
    ]);
    // A long argument is a value, not a held secret; CR and LF are held as the server echoes them.
    expect(commandSecrets('redis', `SET k ${'v'.repeat(2000)}`)).toEqual(['SET']);
    // The guess, which drops a backslash, adds its own form after.
    expect(commandSecrets('redis', 'AUTH "pa\\r\\nss"')).toEqual([
      'AUTH',
      'pa\r\nss',
      'pa  ss',
      'parnss'
    ]);
    // A line the tokenizer cannot read keeps the guess; the next line still decodes.
    expect(commandSecrets('redis', 'SET k "open\nAUTH "s\\x33cret"')).toEqual([
      'AUTH',
      's3cret',
      'SET',
      'open',
      'sx33cret'
    ]);
  });

  it('the strict schema takes the request and refuses parameters and an unknown engine', () => {
    expect(nativeRequestSchema.safeParse(command).success).toBe(true);
    expect(nativeRequestSchema.safeParse({ ...command, parameters: [] }).success).toBe(false);
    expect(nativeRequestSchema.safeParse({ ...command, providerId: 'memcached' }).success).toBe(
      false
    );
    expect(nativeRequestSchema.safeParse({ ...command, providerId: 'kv-test' }).success).toBe(true);
  });
});

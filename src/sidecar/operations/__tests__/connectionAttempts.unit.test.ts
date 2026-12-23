import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { toActivity } from '@sidecar/operations/activity/activityDecoder';
import { withAttemptScope } from '@sidecar/operations/attemptScope';
import {
  type AttemptBegin,
  attemptMessage,
  ConnectionAttemptLog
} from '@sidecar/operations/connectionAttempts';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { OperationLogsService } from '@sidecar/operations/operationLogsService';
import * as schema from '@sidecar/platform/storage/schema';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { eq } from 'drizzle-orm';

/**
 * The recorder of connection attempts: one row per attempt through the one log owner, the observed
 * steps, the stage word from the error's code, no secret and no address in the row, and no throw
 * into the opener when the log fails.
 */

const { db, sqlite, path } = createTestDatabase('connection-attempts');
const repository = new OperationLogsRepository(db);
const owner = new OperationLogsService(repository.activity, repository);
const attempts = new ConnectionAttemptLog(owner);

const row = (operationId: string) =>
  db
    .select()
    .from(schema.operationLogs)
    .where(eq(schema.operationLogs.operationId, operationId))
    .get();
const activity = (operationId: string) => toActivity(row(operationId)!);
const steps = (operationId: string) =>
  sqlite
    .query(
      `SELECT sequence, phase, outcome, metadata, started_at AS startedAt, finished_at AS finishedAt
         FROM operation_log_steps WHERE operation_id = ? ORDER BY sequence`
    )
    .all(operationId) as {
    sequence: number;
    phase: string;
    outcome: string;
    metadata: string | null;
    startedAt: number;
    finishedAt: number;
  }[];
const count = () =>
  (sqlite.query('SELECT count(*) AS n FROM operation_logs').get() as { n: number }).n;

const SECRETS = ['db.internal.example', 'app_user', 'hunter2-pass', 'bastion.example'];

const TEST: AttemptBegin = {
  operationId: 'test:op-1',
  providerId: 'postgresql',
  action: 'test',
  connectionId: null,
  target: { kind: 'unsaved-test', version: 1, providerId: 'postgresql', label: 'Orders' },
  origin: 'user',
  source: 'connection-form',
  secrets: SECRETS
};

/** A driver error with a code, as the pg driver throws it. */
function codeError(message: string, code: string, cause?: unknown): Error {
  return Object.assign(new Error(message, cause === undefined ? {} : { cause }), { code });
}

beforeEach(() => {
  sqlite.exec('DELETE FROM operation_logs; DELETE FROM connections');
  sqlite.exec(
    "INSERT INTO connections (id, name, uri, provider_id, created_at, updated_at) VALUES ('pg1', 'Orders', 'x', 'postgresql', 1, 1)"
  );
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('begin and the end', () => {
  it('a good attempt is one connection row with its steps in order, success', async () => {
    const answer = await attempts.record(TEST, undefined, async (step) => {
      await step('tunnel', async () => 'tunnel', { transport: 'ssh' });
      await step('connect', async () => 'client');
      return step('identity', async () => 'pg 17');
    });

    expect(answer).toBe('pg 17');
    expect(count()).toBe(1);
    expect(activity('test:op-1')).toMatchObject({
      providerId: 'postgresql',
      category: 'connection',
      action: 'test',
      origin: 'user',
      source: 'connection-form',
      connectionId: null,
      parentOperationId: null,
      state: 'success',
      targetSnapshot: { kind: 'unsaved-test', providerId: 'postgresql', label: 'Orders' }
    });
    expect(activity('test:op-1').error).toBeUndefined();
    expect(row('test:op-1')?.durationMs).toBeGreaterThanOrEqual(0);
    const stored = steps('test:op-1');
    expect(stored.map((s) => [s.sequence, s.phase, s.outcome])).toEqual([
      [1, 'tunnel', 'success'],
      [2, 'connect', 'success'],
      [3, 'identity', 'success']
    ]);
    expect(JSON.parse(stored[0]?.metadata ?? '{}')).toEqual({ transport: 'ssh' });
    for (const step of stored) expect(step.finishedAt).toBeGreaterThanOrEqual(step.startedAt);
  });

  it('a saved attempt keeps the profile ID and its label, with no native part', async () => {
    await attempts.record(
      {
        ...TEST,
        operationId: 'test:op-saved',
        connectionId: 'pg1',
        target: { kind: 'saved', version: 1, profileId: 'pg1', configRevision: 3, label: 'Orders' }
      },
      undefined,
      async () => {}
    );
    expect(activity('test:op-saved')).toMatchObject({
      connectionId: 'pg1',
      targetSnapshot: { kind: 'saved', profileId: 'pg1', configRevision: 3, label: 'Orders' }
    });
  });

  it('a failed step names its stage from the raw error, before the opener words it', async () => {
    const error = await attempts
      .record(TEST, undefined, async (step) => {
        await step('tunnel', async () => {});
        try {
          await step('connect', async () => {
            throw codeError('password authentication failed for user "app_user"', '28P01');
          });
        } catch {
          // The opener words the error; the stage stays the raw error's.
          throw new Error('The server refused the user name or the password.');
        }
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toBe('The server refused the user name or the password.');
    expect(activity('test:op-1')).toMatchObject({
      state: 'error',
      error: {
        code: 'AUTH_FAILED',
        sqlState: '28P01',
        phase: 'auth',
        message: 'The server refused the user name or the password.'
      }
    });
    const stored = steps('test:op-1');
    expect(stored.map((s) => [s.phase, s.outcome])).toEqual([
      ['tunnel', 'success'],
      ['connect', 'error']
    ]);
    expect(JSON.parse(stored[1]?.metadata ?? '{}')).toEqual({ code: 'AUTH_FAILED' });
  });

  it('a tunnel step that fails is the tunnel stage, also when its error is a DNS code', async () => {
    await attempts
      .record(TEST, undefined, (step) =>
        step('tunnel', async () => {
          throw codeError('getaddrinfo ENOTFOUND bastion.example', 'ENOTFOUND');
        })
      )
      .catch(() => {});
    expect(activity('test:op-1').error).toMatchObject({ phase: 'tunnel', code: 'HOST_NOT_FOUND' });
  });

  it('an error no table names takes the failed step, else `unknown`, with CONNECT_FAILED', async () => {
    await attempts
      .record(TEST, undefined, (step) =>
        step('connect', async () => {
          throw new Error('Something odd');
        })
      )
      .catch(() => {});
    await attempts
      .record({ ...TEST, operationId: 'test:op-2' }, undefined, async () => {
        throw new Error('The server answered no identity.');
      })
      .catch(() => {});
    await attempts
      .record({ ...TEST, operationId: 'test:op-3' }, undefined, (step) =>
        step('identity', async () => {
          throw new Error('The server answered no identity.');
        })
      )
      .catch(() => {});

    expect(activity('test:op-1').error).toMatchObject({ phase: 'connect', code: 'CONNECT_FAILED' });
    expect(activity('test:op-2').error).toMatchObject({ phase: 'unknown', code: 'CONNECT_FAILED' });
    expect(activity('test:op-3').error).toMatchObject({ phase: 'unknown', code: 'CONNECT_FAILED' });
  });

  it('an aborted attempt ends cancelled with no error, and its step is cancelled', async () => {
    const controller = new AbortController();
    await attempts
      .record(TEST, controller.signal, (step) =>
        step('connect', async () => {
          controller.abort(new Error('stopped'));
          throw new Error('stopped');
        })
      )
      .catch(() => {});

    expect(activity('test:op-1').state).toBe('cancelled');
    expect(activity('test:op-1').error).toBeUndefined();
    expect(steps('test:op-1').map((s) => s.outcome)).toEqual(['cancelled']);
  });

  it('ends once: a late cancel cannot replace the success', async () => {
    const attempt = attempts.begin(TEST);
    await attempt.succeed();
    await attempt.cancel();
    await attempt.fail(new Error('late'));
    expect(activity('test:op-1').state).toBe('success');
  });

  it('writes a reconnect reason and its number', async () => {
    await attempts.record(
      {
        ...TEST,
        operationId: 'reconnect:pg1:1',
        action: 'reconnect',
        connectionId: 'pg1',
        target: { kind: 'saved', version: 1, profileId: 'pg1', label: 'Orders' },
        origin: 'system',
        source: 'background',
        reason: 'connection-lost',
        attempt: 2
      },
      undefined,
      async () => {}
    );
    expect(activity('reconnect:pg1:1')).toMatchObject({
      action: 'reconnect',
      origin: 'system',
      reason: 'connection-lost',
      attempt: 2
    });
  });
});

describe('the scope', () => {
  it('an attempt with no scope and no origin of its own is system, background, no parent', async () => {
    const { origin: _origin, source: _source, ...bare } = TEST;
    await attempts.record(bare, undefined, async () => {});
    expect(activity('test:op-1')).toMatchObject({
      origin: 'system',
      source: 'background',
      parentOperationId: null
    });
  });

  it('an attempt inside a scope takes its parent, origin and source', async () => {
    const { origin: _origin, source: _source, ...bare } = TEST;
    await withAttemptScope({ parentOperationId: 'q-1', origin: 'mcp', source: 'mcp' }, () =>
      attempts.record(bare, undefined, async () => {})
    );
    expect(activity('test:op-1')).toMatchObject({
      origin: 'mcp',
      source: 'mcp',
      parentOperationId: 'q-1'
    });
  });
});

describe('no secret, no address', () => {
  it('a message that echoes the host, the user, the password and an address keeps none', async () => {
    const message =
      'connect ECONNREFUSED 10.20.30.40:5432 (db.internal.example) as app_user with hunter2-pass via [fe80::1]:22 and ::1:6379';
    await attempts
      .record(TEST, undefined, (step) =>
        step('connect', async () => {
          throw codeError(message, 'ECONNREFUSED');
        })
      )
      .catch(() => {});

    const stored = row('test:op-1')!;
    const text = JSON.stringify(stored);
    for (const secret of [...SECRETS, '10.20.30.40', 'fe80::1', '::1:6379']) {
      expect(text).not.toContain(secret);
    }
    expect(activity('test:op-1').error).toMatchObject({ phase: 'tcp', code: 'CONNECTION_REFUSED' });
    expect(activity('test:op-1').error?.message).toContain('ECONNREFUSED');
  });

  it('attemptMessage hides each secret of the list and each address', () => {
    expect(attemptMessage('at 127.0.0.1:6380 for db.internal.example', SECRETS)).toBe(
      'at [redacted] for [redacted]'
    );
    // A hidden host keeps no port.
    expect(attemptMessage('Cannot reach db.internal.example:5432: refused', SECRETS)).toBe(
      'Cannot reach [redacted]: refused'
    );
    expect(attemptMessage('Database 3 does not exist.', SECRETS)).toBe(
      'Database 3 does not exist.'
    );
  });

  it('a message over 4 KiB is cut and says so', async () => {
    await attempts
      .record(TEST, undefined, async () => {
        throw new Error('x'.repeat(10_000));
      })
      .catch(() => {});
    expect(Buffer.byteLength(activity('test:op-1').error?.message ?? '', 'utf8')).toBe(4096);
    expect(activity('test:op-1').truncated).toEqual({ message: true });
  });
});

describe('a log failure never fails the attempt', () => {
  it('a begin that throws leaves the attempt running with no row', async () => {
    const begin = spyOn(owner, 'begin').mockImplementation(() => {
      throw new Error('disk I/O error');
    });
    const answer = await attempts.record(TEST, undefined, async (step) =>
      step('connect', async () => 42)
    );
    begin.mockRestore();
    expect(answer).toBe(42);
    expect(count()).toBe(0);
  });

  it('a step or a finish that throws keeps the result and the error of the attempt', async () => {
    const phase = spyOn(owner, 'phase').mockImplementation(() => {
      throw new Error('disk I/O error');
    });
    const finish = spyOn(owner, 'finish').mockImplementation(async () => {
      throw new Error('disk I/O error');
    });
    const answer = await attempts.record(TEST, undefined, (step) =>
      step('connect', async () => 'ok')
    );
    const failure = await attempts
      .record({ ...TEST, operationId: 'test:op-2' }, undefined, (step) =>
        step('connect', async () => {
          throw new Error('refused');
        })
      )
      .catch((error: Error) => error.message);
    phase.mockRestore();
    finish.mockRestore();

    expect([answer, failure]).toEqual(['ok', 'refused']);
  });

  it('a target the schema refuses writes no row and the attempt goes on', async () => {
    const answer = await attempts.record(
      { ...TEST, target: { kind: 'unsaved-test', version: 1, providerId: '', label: 'x' } },
      undefined,
      async () => 'ok'
    );
    expect(answer).toBe('ok');
    expect(count()).toBe(0);
  });

  it('a stage outside the closed list ends a connection row as `unknown`', async () => {
    owner.begin({
      operationId: 'raw',
      providerId: 'postgresql',
      category: 'connection',
      action: 'test',
      origin: 'user',
      source: 'connection-form',
      connectionId: null,
      target: TEST.target
    });
    expect(
      await owner.finish('raw', {
        state: 'error',
        durationMs: 1,
        error: { code: 'X', message: 'm', phase: 'handshake' }
      })
    ).toBe(true);
    expect(row('raw')?.status).toBe('error');
    expect(JSON.parse(row('raw')?.activityMetadata ?? '{}').error.phase).toBe('unknown');
  });
});

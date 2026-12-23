import { describe, expect, it } from 'bun:test';
import type { RedisBulkReview, RedisBulkSummary } from '@shared/providers/redis/redisBulk';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import { READ_ONLY_TEXT } from '@sidecar/providers/sql/writes/sqlWriteRules';
import { WriteReviews } from '@sidecar/providers/writes/writeReviews';
import {
  BULK_REVIEW_INVALID_TEXT,
  createRedisBulkRouter
} from '@sidecar/query/redisTabs/redisBulkRouter';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import type { TRPCError } from '@trpc/server';

/**
 * The key browser's bulk routes with a fake connection at the lease: the checks before any key
 * is read, a pattern that matches nothing, the review token, one run a tab, a profile edit or a
 * lost connection during a run, and the log row of a run whose keys the server refused. The live
 * suite runs the same routes on the Redis fixture.
 */

const b64 = (value: string) => Buffer.from(value).toString('base64');
const KEYS = [b64('a'), b64('b'), b64('c')];

type Reply = Record<string, unknown>;
const bytes = (text: string) => new TextEncoder().encode(text);

function setup(options: { readOnly?: boolean; tab?: Record<string, unknown> | null } = {}) {
  const profile = {
    id: 'rd1',
    providerId: 'redis',
    name: 'Cache',
    target: {
      connectionId: 'rd1',
      revision: 1,
      config: { accessMode: options.readOnly ? 'read-only' : 'read-write' }
    },
    writeProtection: false,
    storeResultDocs: 'off'
  };
  /** What the next `runProfile` answers; a test edits it to change the profile mid-run. */
  const now = { profile };
  /** Each pipeline the fake server got, and what it answers. */
  const sent: string[][][] = [];
  let answer: (commands: string[][]) => Promise<Reply[]> = async (commands) =>
    commands.map(() => ({ kind: 'integer', text: '1' }));
  let leaseError: Error | null = null;
  const tab =
    options.tab === undefined
      ? { id: 't1', type: 'redis', view: 'keys', connectionId: 'rd1', database: '2' }
      : options.tab;
  const rows: { begin?: unknown; finish?: unknown }[] = [];
  const router = createRedisBulkRouter({
    workspaceModel: {
      getTab: async () => tab as never,
      isTabOpen: async () => tab !== null
    },
    operationsModel: new OperationsModel(),
    operationLogsModel: {
      owner: {
        begin: (row: unknown) => rows.push({ begin: row }),
        finish: async (_id: string, finish: unknown) => {
          rows.push({ finish });
        }
      }
    } as never,
    connections: {
      lease: async () => {
        if (leaseError) throw leaseError;
        return {
          connection: {
            pipeline: async (commands: unknown[][]) => {
              const text = commands.map((command) =>
                command.map((part) =>
                  part instanceof Uint8Array ? new TextDecoder().decode(part) : String(part)
                )
              );
              sent.push(text);
              return answer(text);
            }
          },
          release: () => {}
        } as never;
      }
    },
    writeReviews: new WriteReviews(),
    runProfile: async () => now.profile as never
  });
  const caller = createCallerFactory(router)({});
  let n = 0;
  return {
    sent,
    rows,
    now,
    answers: (next: typeof answer) => {
      answer = next;
    },
    failLease: (error: Error) => {
      leaseError = error;
    },
    prepare: (action: unknown) =>
      caller.prepare({ tabId: 't1', action, operationId: `count-${++n}` }),
    run: (action: unknown, token?: string) =>
      caller.run({
        tabId: 't1',
        action,
        operationId: `run-${++n}`,
        ...(token === undefined ? {} : { writeReviewToken: token })
      })
  };
}

const message = async (promise: Promise<unknown>) => (await rejection<TRPCError>(promise)).message;

describe('the checks before any key is read', () => {
  it('a tab that is gone or is no Redis tab is not found', async () => {
    const gone = setup({ tab: null });
    expect((await rejection<TRPCError>(gone.prepare({ kind: 'delete', keys: KEYS }))).code).toBe(
      'NOT_FOUND'
    );
    const other = setup({ tab: { id: 't1', type: 'query', connectionId: 'rd1' } });
    expect((await rejection<TRPCError>(other.prepare({ kind: 'delete', keys: KEYS }))).code).toBe(
      'NOT_FOUND'
    );
  });

  it('refuses an action that is not one, and each bound in its words', async () => {
    const t = setup();
    expect(await message(t.prepare({ kind: 'drop' }))).toBe('The action is not valid.');
    expect(await message(t.prepare({ kind: 'delete', keys: [KEYS[0], KEYS[0]] }))).toBe(
      'The selection holds a key twice.'
    );
    expect(await message(t.prepare({ kind: 'expire', keys: KEYS, seconds: '0' }))).toMatch(
      /TTL is a whole number/
    );
    expect(await message(t.prepare({ kind: 'pattern', pattern: 'x'.repeat(5000) }))).toBe(
      'The pattern is longer than 4 KiB. Use the console.'
    );
    expect(await message(t.prepare({ kind: 'pattern', pattern: 'u:*', type: 'has space' }))).toBe(
      'A type is up to 64 letters, digits, _, . or -.'
    );
    expect(t.sent).toEqual([]);
  });

  it('a read-only profile is refused before any key is read', async () => {
    const t = setup({ readOnly: true });
    const error = await rejection<TRPCError>(t.prepare({ kind: 'pattern', pattern: 'u:*' }));
    expect(error.code).toBe('FORBIDDEN');
    expect(error.message).toBe(READ_ONLY_TEXT);
    expect(t.sent).toEqual([]);
  });
});

describe('the review', () => {
  it('a pattern that matches no key answers so, with no token to run', async () => {
    const t = setup();
    // One SCAN round that ends at cursor 0 with no key.
    t.answers(async (commands) =>
      commands.map(() => ({
        kind: 'array',
        items: [
          { kind: 'bulk', bytes: bytes('0') },
          { kind: 'array', items: [] }
        ]
      }))
    );
    const review = await t.prepare({ kind: 'pattern', pattern: 'nothing:*' });
    expect(review).toEqual({ kind: 'pattern', keys: 0, counted: 'all' });
    expect(t.sent[0]?.[0]?.[0]).toBe('SCAN');
  });

  it('a connection that cannot be leased for the count says why', async () => {
    const t = setup();
    t.failLease(new RedisConnectionError('connect', 'Could not connect to cache:6379.'));
    const error = await rejection<TRPCError>(t.prepare({ kind: 'pattern', pattern: 'u:*' }));
    expect(error.code).toBe('BAD_REQUEST');
    expect(error.message).toBe('Could not connect to cache:6379.');
  });

  it('a selection is reviewed with no read, naming its first keys and the database', async () => {
    const t = setup();
    const review = (await t.prepare({ kind: 'delete', keys: KEYS })) as RedisBulkReview;
    expect(review).toMatchObject({
      kind: 'delete',
      keys: 3,
      counted: 'all',
      sample: KEYS,
      reasons: ['bulk-delete'],
      connectionName: 'Cache',
      database: '2'
    });
    expect(t.sent).toEqual([]);
  });
});

describe('the run', () => {
  it('runs only with the token of its own action, once', async () => {
    const t = setup();
    const action = { kind: 'delete', keys: KEYS };
    // With no token, the run asks for the review and writes nothing.
    const untokened = await rejection<TRPCError>(t.run(action));
    expect(untokened.code).toBe('BAD_REQUEST');
    expect(t.sent).toEqual([]);
    const review = (await t.prepare(action)) as RedisBulkReview;
    expect(await message(t.run({ kind: 'delete', keys: KEYS.slice(0, 2) }, review.token))).toBe(
      BULK_REVIEW_INVALID_TEXT
    );
    const again = (await t.prepare(action)) as RedisBulkReview;
    const summary = await t.run(action, again.token);
    expect(summary).toMatchObject({ kind: 'delete', done: 3, ended: 'complete' });
    expect(t.sent.flat().map((command) => command[0])).toEqual(['UNLINK', 'UNLINK', 'UNLINK']);
    expect(await message(t.run(action, again.token))).toBe(BULK_REVIEW_INVALID_TEXT);
  });

  it('a second run on the tab while one runs is refused', async () => {
    const t = setup();
    const action = { kind: 'delete', keys: KEYS };
    let release: () => void = () => {};
    t.answers(
      (commands) =>
        new Promise((resolve) => {
          release = () => resolve(commands.map(() => ({ kind: 'integer', text: '1' })));
        })
    );
    const first = (await t.prepare(action)) as RedisBulkReview;
    const second = (await t.prepare(action)) as RedisBulkReview;
    const running = t.run(action, first.token);
    for (let i = 0; i < 1000 && t.sent.length === 0; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const refused = await rejection<TRPCError>(t.run(action, second.token));
    expect(refused.code).toBe('CONFLICT');
    expect(refused.message).toBe('A bulk action runs on this tab. Stop it, or wait for its end.');
    release();
    expect((await running).ended).toBe('complete');
  });

  it('a profile edit during the run ends it with what ran, and says why', async () => {
    const t = setup();
    const many = Array.from({ length: 1200 }, (_, i) => b64(`k${i}`));
    const action = { kind: 'delete', keys: many };
    const review = (await t.prepare(action)) as RedisBulkReview;
    t.answers(async (commands) => {
      // After the first batch the profile turns read-only.
      t.now.profile = {
        ...t.now.profile,
        target: { ...t.now.profile.target, config: { accessMode: 'read-only' } }
      };
      return commands.map(() => ({ kind: 'integer', text: '1' }));
    });
    const summary = (await t.run(action, review.token)) as RedisBulkSummary & {
      message?: string;
    };
    expect(summary.ended).toBe('failed');
    expect(summary.done).toBeGreaterThan(0);
    expect(summary.done).toBeLessThan(many.length);
    expect(summary.message).toBe(
      'The connection settings changed during the run, so it stopped. Start the action again.'
    );
  });

  it('a connection lost during the run answers what is known to have run', async () => {
    const t = setup();
    const action = { kind: 'expire', keys: KEYS, seconds: '60' };
    const review = (await t.prepare(action)) as RedisBulkReview;
    t.answers(async () => {
      throw new RedisConnectionError('closed', 'The connection closed.');
    });
    const summary = (await t.run(action, review.token)) as RedisBulkSummary & {
      message?: string;
    };
    expect(summary).toMatchObject({ kind: 'expire', done: 0, ended: 'lost' });
    expect(summary.message).toBeDefined();
    expect(t.sent[0]?.[0]?.[0]).toBe('EXPIRE');
  });

  it("a run whose keys the server refused logs an error with the reply's prefix, never a key", async () => {
    const t = setup();
    const action = { kind: 'delete', keys: KEYS };
    const review = (await t.prepare(action)) as RedisBulkReview;
    t.answers(async (commands) =>
      commands.map((_, i) =>
        i === 1
          ? { kind: 'error', bytes: bytes('WRONGTYPE wrong kind of value') }
          : { kind: 'integer', text: '1' }
      )
    );
    const summary = await t.run(action, review.token);
    expect(summary).toMatchObject({ done: 2, failed: 1 });
    const finish = t.rows.find((row) => row.finish)?.finish as {
      error?: { code: string; message: string };
    };
    expect(finish.error).toEqual({
      code: 'OPERATION_FAILED',
      message: '1 key not written (WRONGTYPE).'
    });
    expect(JSON.stringify(t.rows)).not.toContain(KEYS[1] as string);
    expect(JSON.stringify(t.rows)).not.toContain('"b"');
  });
});

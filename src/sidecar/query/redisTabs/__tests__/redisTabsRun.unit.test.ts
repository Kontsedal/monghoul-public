import { describe, expect, it } from 'bun:test';
import { REDACTED_COMMAND_TEXT } from '@shared/providers/redis/redisRedactionMarks';
import { createCommandProviders } from '@sidecar/providers/command/commandProviders';
import { redisCommandAdaptersOf } from '@sidecar/providers/command/redisCommandAdapter';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';
import { providerRegistry } from '@sidecar/providers/providerRegistry';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { WriteReviews } from '@sidecar/providers/writes/writeReviews';
import {
  NO_REVIEW_TEXT,
  REVIEW_READ_FAILED_TEXT,
  REVIEW_READ_MS,
  redisExecuteProcedure,
  redisPrepareReviewProcedure
} from '@sidecar/query/redisTabs/redisTabsRun';
import { createCallerFactory, router } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import type { TRPCError } from '@trpc/server';

/**
 * The Redis console's review route with fakes: the token binds the reasons the confirm showed, a
 * read of the keys that cannot reach the server ends the Run with nothing sent, and a review that
 * is no longer needed says so with a reason the window acts on. The live suite proves the same
 * route on the three servers.
 */

const reasonOf = (error: TRPCError) => (error.cause as { reason?: string } | undefined)?.reason;

/** A route over one console tab, a fake profile, a fake run and a fake TYPE read. */
function setup(opts: {
  protect?: boolean;
  readOnly?: boolean;
  text: string;
  /** The profile has no password this launch: `profile` throws PASSWORD_REQUIRED. */
  passwordRequired?: boolean;
}) {
  const types = new Map<string, string>();
  const reads = { fail: false, hang: false, count: 0 };
  const runs: unknown[] = [];
  const tab = {
    id: 't1',
    type: 'redis',
    view: 'console',
    connectionId: 'c1',
    database: '0',
    origin: 'user',
    console: { text: opts.text, requestRevision: 1 }
  };
  const profileOf = () =>
    ({
      id: 'c1',
      providerId: 'redis',
      name: 'Cache',
      target: {
        connectionId: 'c1',
        revision: 1,
        config: { accessMode: opts.readOnly ? 'read-only' : 'read-write', queryTimeoutMs: 30_000 }
      },
      writeProtection: opts.protect === true,
      storeResultDocs: 'on'
    }) as never;
  const [adapter] = redisCommandAdaptersOf(providerRegistry, {
    profile: async () => {
      if (opts.passwordRequired) throw new PasswordRequiredError('c1');
      return profileOf();
    },
    profileForRefusal: async () => profileOf(),
    run: async (input) => {
      runs.push(input);
      return {
        state: 'settled',
        published: true,
        operationId: input.operationId,
        status: 'success',
        result: {}
      } as never;
    },
    read: async (_profile, request, signal) => {
      reads.count++;
      if (reads.fail) throw new Error('connect ECONNREFUSED');
      // A server that never answers: only the read's signal ends the wait.
      if (reads.hang) {
        await new Promise((_, reject) =>
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        );
      }
      return request.commands.map(
        (command): RedisReply => ({
          kind: 'simple',
          bytes: new TextEncoder().encode(
            types.get(new TextDecoder().decode(command[1] as Uint8Array)) ?? 'none'
          )
        })
      );
    }
  });
  const deps = {
    workspaceModel: {
      getTab: async () => tab as never,
      isTabOpen: async () => true
    },
    commandProviders: createCommandProviders(adapter ? [adapter] : []),
    writeReviews: new WriteReviews(),
    writesReleased: () => true
  };
  const caller = createCallerFactory(
    router({
      execute: redisExecuteProcedure(deps),
      prepare: redisPrepareReviewProcedure(deps)
    })
  )({});
  const place = {
    tabId: 't1',
    expectedRequestRevision: 1,
    selectionStart: 0,
    selectionEnd: opts.text.length,
    cursorOffset: 0
  };
  let n = 0;
  return {
    types,
    reads,
    runs,
    prepare: () => caller.prepare(place),
    execute: (writeReviewToken?: string, sendHiddenParts?: boolean) =>
      caller.execute({
        ...place,
        operationId: `op-${++n}`,
        ...(writeReviewToken === undefined ? {} : { writeReviewToken }),
        ...(sendHiddenParts === undefined ? {} : { sendHiddenParts })
      })
  };
}

describe('the review token binds the reasons the confirm showed', () => {
  it('a protected RENAME whose target appears after the review needs a new review', async () => {
    const t = setup({ protect: true, text: 'RENAME a b' });
    const review = await t.prepare();
    expect(review.reasons).toEqual([]);
    // Another client makes b while the confirm is open.
    t.types.set('b', 'hash');
    const stale = await rejection<TRPCError>(t.execute(review.token));
    expect([stale.code, reasonOf(stale)]).toEqual(['BAD_REQUEST', 'write-review-invalid']);
    expect(t.runs).toEqual([]);
    // The new review shows the reason, and its token runs.
    const again = await t.prepare();
    expect(again.reasons).toEqual(['rename-existing']);
    await t.execute(again.token);
    expect(t.runs).toHaveLength(1);
  });

  it('a block reviewed for one reason does not cover a second that came after', async () => {
    const t = setup({ text: 'MULTI\nDEL a b\nRENAME c d\nEXEC' });
    const review = await t.prepare();
    expect(review.reasons).toEqual(['del-many']);
    t.types.set('d', 'string');
    expect(reasonOf(await rejection<TRPCError>(t.execute(review.token)))).toBe(
      'write-review-invalid'
    );
    expect(t.runs).toEqual([]);
  });

  it('a token works once, and no token is refused before anything runs', async () => {
    const t = setup({ text: 'DEL a b' });
    expect(reasonOf(await rejection<TRPCError>(t.execute()))).toBe('write-review-required');
    const review = await t.prepare();
    await t.execute(review.token);
    expect(reasonOf(await rejection<TRPCError>(t.execute(review.token)))).toBe(
      'write-review-invalid'
    );
    expect(t.runs).toHaveLength(1);
  });
});

describe('a read of the keys that cannot reach the server', () => {
  it('ends the Run and the review with nothing sent and no destructive confirm', async () => {
    const t = setup({ text: 'SET k v' });
    t.reads.fail = true;
    const run = await rejection<TRPCError>(t.execute());
    expect([run.code, run.message]).toEqual(['PRECONDITION_FAILED', REVIEW_READ_FAILED_TEXT]);
    const review = await rejection<TRPCError>(t.prepare());
    expect(review.code).toBe('PRECONDITION_FAILED');
    expect(t.runs).toEqual([]);
  });

  it('a read that never answers ends at the review limit', async () => {
    const t = setup({ text: 'SET k v' });
    t.reads.hang = true;
    const started = Date.now();
    const run = await rejection<TRPCError>(t.execute());
    expect(run.code).toBe('PRECONDITION_FAILED');
    expect(Date.now() - started).toBeGreaterThanOrEqual(REVIEW_READ_MS - 100);
    expect(t.runs).toEqual([]);
  }, 15_000);

  it('a command with no key to check reads nothing', async () => {
    const t = setup({ text: 'HSET h f v' });
    t.reads.fail = true;
    await t.execute();
    expect([t.reads.count, t.runs.length]).toEqual([0, 1]);
  });
});

describe('a review that is no longer needed', () => {
  it('says so with the reason write-review-not-needed', async () => {
    const t = setup({ text: 'SET k v' });
    const none = await rejection<TRPCError>(t.prepare());
    expect([none.code, none.message, reasonOf(none)]).toEqual([
      'BAD_REQUEST',
      NO_REVIEW_TEXT,
      'write-review-not-needed'
    ]);
  });
});

describe('a profile with no password this launch', () => {
  it('a text the plan refuses stores its refusal and asks no password', async () => {
    const t = setup({ text: 'KEYS *', passwordRequired: true });
    await t.execute();
    expect(t.runs).toHaveLength(1);
  });

  it('a text the route will run still needs the password', async () => {
    const t = setup({ text: 'GET k', passwordRequired: true });
    const refused = await rejection<TRPCError>(t.execute());
    expect(refused.message).toContain('PASSWORD_REQUIRED');
    expect(t.runs).toHaveLength(0);
  });
});

describe("a command with a log's hidden-part marks", () => {
  it('is refused with the reason hidden-parts and runs nothing, unless the user sends it as it is', async () => {
    const t = setup({ text: 'SET k <5 bytes>' });
    const refused = await rejection<TRPCError>(t.execute());
    expect([refused.code, refused.message, reasonOf(refused)]).toEqual([
      'BAD_REQUEST',
      REDACTED_COMMAND_TEXT,
      'hidden-parts'
    ]);
    expect(t.runs).toHaveLength(0);
    await t.execute(undefined, true);
    expect(t.runs).toHaveLength(1);
  });

  it('a command with no mark runs as before', async () => {
    const t = setup({ text: 'GET k' });
    await t.execute();
    expect(t.runs).toHaveLength(1);
  });
});

describe('a read-only profile', () => {
  it('reads no key before the run refuses the write', async () => {
    const t = setup({ readOnly: true, text: 'SET k v' });
    t.reads.fail = true;
    await t.execute();
    expect(t.reads.count).toBe(0);
    expect(t.runs).toHaveLength(1);
  });
});

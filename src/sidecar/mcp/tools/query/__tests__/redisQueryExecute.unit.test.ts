import { describe, expect, it } from 'bun:test';
import type { CommandRequest } from '@shared/providers/command/commandRequest';
import { REDIS_REFUSAL_WORDS } from '@shared/providers/redis/redisCommandTable';
import { REDIS_REVIEW_LABELS } from '@shared/providers/redis/redisWriteReview';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import {
  executeRedisQuery,
  REDIS_NO_RESULT_LIMIT_TEXT,
  REDIS_OPERATION_EXPIRED_TEXT,
  REDIS_READ_ONLY_TEXT,
  type RedisQueryContext
} from '@sidecar/mcp/tools/query/redisQueryExecute';
import {
  type CommandRunInput,
  type CommandRunProfile,
  createCommandProviders
} from '@sidecar/providers/command/commandProviders';
import { redisCommandAdaptersOf } from '@sidecar/providers/command/redisCommandAdapter';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';
import { providerRegistry } from '@sidecar/providers/providerRegistry';
import { OperationExpiredError } from '@sidecar/providers/providerUnavailable';
import { REDIS_NOT_CHECKED_HINT } from '@sidecar/providers/redis/assistant/redisAssistantWrite';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';

/**
 * MCP's `query_execute` for a Redis request: the console's own plan, the run with an MCP owner
 * and authorization, a console of origin `mcp` or no tab, a write's refusals before any review,
 * the review of a destructive or protected write whatever the policy says, and every refusal
 * before any run, with words that name no argument. The adapter is the real one over a fake
 * profile, run and `TYPE` read.
 */

const request = (text: string, database = '0'): CommandRequest => ({
  version: 1,
  providerId: 'redis',
  kind: 'command',
  database,
  text
});

const PROFILE: CommandRunProfile = {
  id: 'rd-1',
  providerId: 'redis',
  name: 'Sessions',
  target: {
    connectionId: 'rd-1',
    revision: 3,
    config: { queryTimeoutMs: 7000, accessMode: 'read-write' }
  },
  writeProtection: false
};

const simple = (text: string): RedisReply =>
  ({ kind: 'simple', bytes: new TextEncoder().encode(text) }) as RedisReply;

/** The digest the tool binds a call to: the target and the exact text. */
const digestOf = (text: string, database = '0') =>
  writeConfirmationDigest({ connectionId: 'rd-1', configRevision: 3, database, code: text });

function harness(
  options: {
    policy?: 'allow' | 'ask';
    viewProvider?: string;
    known?: boolean;
    profile?: () => Promise<CommandRunProfile>;
    expired?: boolean;
    noEngine?: boolean;
    scope?: unknown;
    accessMode?: 'read-only' | 'read-write';
    writeProtection?: boolean;
    /** The `TYPE` replies, or a read that throws. */
    types?: string[] | 'throws';
    receipt?: { submittedDigest: string; requesterId?: string } | null;
    /** A review queue with room: the card is kept and the hold ends at once. */
    review?: boolean;
  } = {}
) {
  const runs: CommandRunInput[] = [];
  const consoles: Record<string, unknown>[] = [];
  const cards: Record<string, unknown>[] = [];
  const reads: number[] = [];
  const answered: string[] = [];
  const adapters = redisCommandAdaptersOf(providerRegistry, {
    profile: options.profile ?? (async () => PROFILE),
    run: async (input) => {
      runs.push(input);
      return {
        state: 'completed',
        operationId: input.operationId,
        target: { providerId: 'redis', connectionId: 'rd-1', configRevision: 3 },
        status: 'success',
        result: {} as never,
        published: true
      };
    },
    read: async (_profile, read) => {
      reads.push(read.commands.length);
      const types = options.types ?? ['none'];
      if (types === 'throws') throw new Error('connect ECONNREFUSED');
      return types.map(simple);
    },
    receiptOf: () => options.receipt ?? null
  });
  const coordinator = {
    checkClientId: (id: string) => {
      if (options.expired) throw new OperationExpiredError(id);
    },
    registry: { lookup: () => ({ kind: options.known ? 'running' : 'unknown' }) },
    reserveClientReview: () => {},
    releaseReview: () => {}
  };
  const workspaceModel = {
    redisTabs: {
      openConsole: async (params: Record<string, unknown>) => {
        consoles.push(params);
        return { id: 'tab-9' };
      }
    },
    removeTab: async () => {}
  };
  const context: RedisQueryContext = {
    deps: {
      mcpSettings: {
        get: () => ({
          toolPolicy: {
            workspace: 'allow',
            appDelete: 'allow',
            database: options.policy ?? 'allow'
          },
          skipQueryTabs: true,
          scope: options.scope ?? { mode: 'all', connections: [] }
        })
      },
      workspaceModel,
      profileService: {
        get: async () => ({
          providerId: options.viewProvider ?? 'redis',
          availability: 'available',
          name: 'Sessions',
          configRevision: 3,
          config: { accessMode: options.accessMode ?? 'read-write' },
          settings: { writeProtection: options.writeProtection ?? false, storeResultDocs: 'on' }
        })
      },
      queryRunCoordinator: coordinator,
      ...(options.noEngine ? {} : { commandProviders: createCommandProviders(adapters) })
    } as unknown as RedisQueryContext['deps'],
    exclusiveSetup: async () => () => {},
    operationAnswer: async (id, tabId) => {
      answered.push(id);
      return { content: [{ type: 'text', text: JSON.stringify({ answered: true, tabId }) }] };
    },
    review: {
      deps: {
        approvalBroker: {
          findByOperationId: () => undefined,
          hasCapacity: () => options.review === true,
          request: async (card: Record<string, unknown>) => {
            cards.push(card);
            return { approval: { id: 'ap-1', expiresAt: 0 }, rejectedAtCapacity: false };
          }
        },
        approvals: { hold: async () => 'hold_elapsed' },
        queryRunCoordinator: coordinator,
        workspaceModel
      },
      afterDecision: async () => ({
        content: [{ type: 'text', text: JSON.stringify({ state: 'review-required' }) }]
      })
    } as unknown as RedisQueryContext['review']
  };
  const call = (text: string, more: Record<string, unknown> = {}) =>
    executeRedisQuery(context, {
      operationId: 'GEN.rd-1',
      connectionId: 'rd-1',
      request: request(text),
      resultLimit: undefined,
      mode: 'headless',
      title: undefined,
      extra: {},
      left: () => 1000,
      ...more
    });
  return { runs, consoles, cards, reads, answered, call };
}

const answerOf = (result: { content: unknown[] }) =>
  JSON.parse((result.content[0] as { text: string }).text);

describe('query_execute for Redis', () => {
  it('runs a read with no tab: an MCP owner, authorization and log origin, the item cap', async () => {
    const { runs, consoles, reads, call } = harness();
    expect(answerOf(await call('HGETALL "user:42"'))).toEqual({ answered: true });
    expect(consoles).toEqual([]);
    expect(runs).toHaveLength(1);
    const input = runs[0];
    expect(input).toMatchObject({
      operationId: 'GEN.rd-1',
      configRevision: 3,
      request: { providerId: 'redis', database: '0', text: 'HGETALL "user:42"' },
      origin: 'mcp',
      authorization: {
        kind: 'mcp',
        toolName: 'query_execute',
        scope: { connectionId: 'rd-1', database: '0' }
      },
      policy: { commandClass: 'read', command: 'HGETALL', logOrigin: 'mcp' },
      executionOptions: { resultLimit: 10_000, timeoutMs: 7000 },
      publication: 'query-result'
    });
    expect(input).not.toHaveProperty('tabId');
    expect(input?.policy).not.toHaveProperty('requestRevision');
    // A read keeps no digest for a receipt and reads no key's type.
    expect(input?.policy).not.toHaveProperty('submittedDigest');
    expect(reads).toEqual([]);
  });

  it('in tab mode opens one console of origin mcp with the text, and the run is its revision 1', async () => {
    const { runs, consoles, call } = harness();
    const answer = answerOf(await call('GET k', { mode: 'tab', title: 'Sessions read' }));
    expect(answer).toEqual({ answered: true, tabId: 'tab-9' });
    expect(consoles).toEqual([
      { connectionId: 'rd-1', database: 0, text: 'GET k', title: 'Sessions read', origin: 'mcp' }
    ]);
    expect(runs[0]).toMatchObject({ tabId: 'tab-9', policy: { requestRevision: 1 } });
    // The default title, and no second console for a retry of a known ID.
    const fresh = harness();
    await fresh.call('GET k', { mode: 'tab' });
    expect(fresh.consoles[0]).toMatchObject({ title: 'MCP Command' });
    const retry = harness({ known: true });
    await retry.call('GET k', { mode: 'tab' });
    expect(retry.consoles).toEqual([]);
    expect(retry.runs[0]).not.toHaveProperty('tabId');
  });

  it('refuses a command that leaves the database and a credential, before any run', async () => {
    const texts = [
      'SELECT 1',
      'MOVE k 1',
      'SWAPDB 0 1',
      'COPY a b DB 1',
      'MIGRATE h 1 k 0 5 AUTH hunter2',
      'FLUSHALL',
      'FLUSHDB',
      'AUTH admin hunter2',
      'HELLO 3 AUTH u hunter2',
      'CONFIG SET requirepass hunter2',
      'ACL SETUSER u >hunter2',
      'GET a\nGET b',
      'SET a b\nSET c d',
      'GET "open'
    ];
    for (const text of texts) {
      const { runs, consoles, cards, call } = harness({ review: true });
      const result = await call(text, { mode: 'tab' });
      const answer = answerOf(result);
      expect(answer.state, text).toBe('rejected');
      expect(answer.error.code, text).toBe('STATEMENT_NOT_SUPPORTED');
      expect(JSON.stringify(answer), text).not.toContain('hunter2');
      expect(runs, text).toEqual([]);
      expect(consoles, text).toEqual([]);
      expect(cards, text).toEqual([]);
    }
  });

  it('reads a command by its name only: a name renamed on the server is unknown, and case is folded', async () => {
    // A server's rename-command gives FLUSHDB or DEL a new name. The table does not know the new
    // name, so it is refused before any read or run, in the table's words.
    for (const text of ['xflushdb', 'MY_DEL a b', 'Flush_All_Renamed']) {
      const { runs, reads, cards, call } = harness({ review: true });
      const answer = answerOf(await call(text));
      expect(answer.state, text).toBe('rejected');
      expect(answer.error, text).toEqual({
        code: 'STATEMENT_NOT_SUPPORTED',
        message: REDIS_REFUSAL_WORDS.unknown,
        reason: 'unknown'
      });
      expect([runs, reads, cards], text).toEqual([[], [], []]);
    }
    // Lower and mixed case is the command itself: flushdb is refused as FLUSHDB, and del of two
    // keys is the destructive DEL.
    const lower = harness({ review: true });
    expect(answerOf(await lower.call('flushdb')).error.message).toBe(
      answerOf(await harness({ review: true }).call('FLUSHDB')).error.message
    );
    const del = harness({ review: true });
    expect(answerOf(await del.call('dEl a b'))).toEqual({ state: 'review-required' });
    expect(del.cards[0]).toMatchObject({
      risk: 'destructive',
      destructiveHints: [REDIS_REVIEW_LABELS['del-many']]
    });
  });

  it('refuses a result limit, another engine, no engine, an expired ID and a missing password', async () => {
    const limit = answerOf(await harness().call('GET k', { resultLimit: 5 }));
    expect(limit.error).toEqual({ code: 'INVALID_REQUEST', message: REDIS_NO_RESULT_LIMIT_TEXT });
    const other = answerOf(await harness({ viewProvider: 'postgresql' }).call('GET k'));
    expect(other.error.code).toBe('PROFILE_NOT_FOUND');
    const none = answerOf(await harness({ noEngine: true }).call('GET k'));
    expect(none.error).toEqual({
      code: 'CAPABILITY_UNAVAILABLE',
      message: 'This build runs no Redis command.'
    });
    // A read of an earlier runtime has no receipt: its outcome is not known. A read under a
    // write's ID conflicts (below).
    const expired = answerOf(await harness({ expired: true }).call('GET k'));
    expect(expired.error).toEqual({
      code: 'OPERATION_EXPIRED',
      message: REDIS_OPERATION_EXPIRED_TEXT
    });
    const password = harness({
      profile: async () => {
        throw new PasswordRequiredError('rd-1');
      }
    });
    const refused = answerOf(await password.call('GET k'));
    expect(refused.error.code).toBe('PASSWORD_REQUIRED');
    expect(password.runs).toEqual([]);
  });

  it('a read the policy asks about goes to review: a full queue refuses it, and nothing runs', async () => {
    const { runs, consoles, call } = harness({ policy: 'ask' });
    const answer = answerOf(await call('GET k', { mode: 'tab' }));
    // The review's own refusal: no console is opened for a review nobody sees.
    expect(answer.error.code).toBe('REVIEW_QUEUE_FULL');
    expect(runs).toEqual([]);
    expect(consoles).toEqual([]);
  });

  it('refuses a read of the whole server under an allowlist of some databases', async () => {
    const some = harness({
      scope: { mode: 'selected', connections: [{ connectionId: 'rd-1', databases: ['0'] }] }
    });
    const answer = answerOf(await some.call('SLOWLOG GET 10', { mode: 'tab' }));
    expect(answer.error.code).toBe('OUT_OF_SCOPE');
    expect(answer.error.message).toContain('SLOWLOG GET reads the whole server');
    expect(some.runs).toEqual([]);
    expect(some.consoles).toEqual([]);
    // With every database of the connection, it runs.
    const every = harness({
      scope: { mode: 'selected', connections: [{ connectionId: 'rd-1' }] }
    });
    await every.call('SLOWLOG GET 10');
    expect(every.runs).toHaveLength(1);
  });
});

describe("an assistant's Redis write", () => {
  it("runs a plain write under allow with no review: the policy keeps the call's digest", async () => {
    const { runs, cards, reads, call } = harness({ review: true });
    expect(answerOf(await call('SET session:1 PLANTED-VALUE-8'))).toEqual({ answered: true });
    expect(cards).toEqual([]);
    // The tool read the key's type once before it decided.
    expect(reads).toEqual([1]);
    expect(runs).toHaveLength(1);
    // The MCP authorization makes the requester `mcp`; the owner needs a transport's context.
    expect(runs[0]).toMatchObject({
      origin: 'mcp',
      authorization: {
        kind: 'mcp',
        toolName: 'query_execute',
        scope: { connectionId: 'rd-1', database: '0' }
      },
      request: { text: 'SET session:1 PLANTED-VALUE-8' }
    });
    expect(runs[0]?.policy).toEqual({
      commandClass: 'write',
      command: 'SET',
      logOrigin: 'mcp',
      destructive: false,
      reviewed: false,
      submittedDigest: await digestOf('SET session:1 PLANTED-VALUE-8')
    });
  });

  it('refuses a write on a read-only profile and in a build without writes, before any review', async () => {
    const readOnly = harness({ accessMode: 'read-only', review: true, policy: 'ask' });
    const refused = answerOf(await readOnly.call('DEL a b', { mode: 'tab' }));
    expect(refused).toMatchObject({
      state: 'rejected',
      error: { code: 'WRITE_DISABLED', message: REDIS_READ_ONLY_TEXT }
    });
    expect([readOnly.runs, readOnly.cards, readOnly.consoles, readOnly.reads]).toEqual([
      [],
      [],
      [],
      []
    ]);
    // A read on it still runs.
    await readOnly.call('GET k');
  });

  it('a destructive write opens a review under allow, with its reasons and the command only', async () => {
    const { runs, cards, consoles, call } = harness({ review: true });
    const answer = answerOf(await call('DEL session:1 session:2', { mode: 'headless' }));
    expect(answer).toEqual({ state: 'review-required' });
    expect(runs).toEqual([]);
    expect(consoles).toEqual([
      {
        connectionId: 'rd-1',
        database: 0,
        text: 'DEL session:1 session:2',
        title: 'MCP Command (Review)',
        origin: 'mcp'
      }
    ]);
    expect(cards).toHaveLength(1);
    const card = cards[0] as Record<string, unknown>;
    expect(card).toMatchObject({
      kind: 'query',
      toolName: 'query_execute',
      risk: 'destructive',
      summary: 'An AI assistant wants to run a destructive write (DEL) on Sessions / db0.',
      destructiveHints: [REDIS_REVIEW_LABELS['del-many']],
      presentation: { title: expect.stringContaining('Run a write (DEL)') },
      tabId: 'tab-9',
      submittedDigest: await digestOf('DEL session:1 session:2')
    });
    expect(card).not.toHaveProperty('writeProtection');
  });

  it('a write on a protected profile opens a review under allow, with the notice', async () => {
    const { runs, cards, call } = harness({ review: true, writeProtection: true });
    await call('SET k v');
    expect(runs).toEqual([]);
    expect(cards[0]).toMatchObject({
      risk: 'write',
      summary: 'An AI assistant wants to run a write (SET) on Sessions / db0.',
      writeProtection: { connectionName: 'Sessions', target: '0', scope: 'database' }
    });
    expect(cards[0]).not.toHaveProperty('destructiveHints');
    // A read on it follows the policy.
    const read = harness({ review: true, writeProtection: true });
    await read.call('GET k');
    expect([read.cards.length, read.runs.length]).toEqual([0, 1]);
  });

  it('a plain write under ask opens a review; the card shows no value', async () => {
    const { cards, call } = harness({ review: true, policy: 'ask' });
    await call('SET "session:1" PLANTED-VALUE-8');
    const card = cards[0] as { argsPreview: unknown; summary: string; risk: string };
    expect(card.risk).toBe('write');
    expect(card).not.toHaveProperty('destructiveHints');
    expect(JSON.stringify(card.argsPreview)).toContain('<15 bytes>');
    expect(JSON.stringify(card.argsPreview)).not.toContain('PLANTED-VALUE-8');
    expect(card.summary).not.toContain('PLANTED');
    expect(card.summary).not.toContain('session:1');
  });

  it('a block with one write is a write, and a block of reads is a read', async () => {
    const write = harness({ review: true, policy: 'ask' });
    await write.call('MULTI\nGET a\nINCR n\nEXEC');
    expect(write.cards[0]).toMatchObject({
      risk: 'write',
      summary: 'An AI assistant wants to run a write (MULTI) on Sessions / db0.',
      presentation: { title: expect.stringContaining('Run a write (MULTI block)') }
    });
    const read = harness({ review: true, policy: 'ask' });
    await read.call('MULTI\nGET a\nGET b\nEXEC');
    expect(read.cards[0]).toMatchObject({
      summary: 'An AI assistant wants to run a read (MULTI) on Sessions / db0.',
      presentation: { title: expect.stringContaining('Run a read (MULTI block)') }
    });
    expect(read.reads).toEqual([]);
  });

  it('a key of another type makes a SET destructive; a failed read or no password says keys not checked', async () => {
    const hash = harness({ review: true, types: ['hash'] });
    await hash.call('SET k v');
    expect(hash.cards[0]).toMatchObject({
      risk: 'destructive',
      destructiveHints: [REDIS_REVIEW_LABELS['set-other-type']]
    });
    const failed = harness({ review: true, types: 'throws' });
    expect(answerOf(await failed.call('SET k v')).state).toBe('review-required');
    expect(failed.cards[0]).toMatchObject({
      risk: 'destructive',
      destructiveHints: [REDIS_NOT_CHECKED_HINT]
    });
    const locked = harness({
      review: true,
      profile: async () => {
        throw new PasswordRequiredError('rd-1');
      }
    });
    await locked.call('SET k v');
    expect(locked.cards[0]).toMatchObject({ destructiveHints: [REDIS_NOT_CHECKED_HINT] });
    expect(locked.reads).toEqual([]);
    // With no password a plain write with no key to check is refused by the run's profile.
    const incr = harness({
      review: true,
      profile: async () => {
        throw new PasswordRequiredError('rd-1');
      }
    });
    expect(answerOf(await incr.call('INCR n')).error.code).toBe('PASSWORD_REQUIRED');
    expect(incr.cards).toEqual([]);
  });

  it("an ID of an earlier runtime answers from its write's receipt, or conflicts, or is expired", async () => {
    const text = 'SET k v';
    const same = harness({ expired: true, receipt: { submittedDigest: await digestOf(text) } });
    expect(answerOf(await same.call(text))).toEqual({ answered: true });
    expect([same.runs, same.answered]).toEqual([[], ['GEN.rd-1']]);
    const other = harness({ expired: true, receipt: { submittedDigest: 'other' } });
    expect(answerOf(await other.call(text)).error.code).toBe('REQUEST_CONFLICT');
    const user = harness({
      expired: true,
      receipt: { submittedDigest: await digestOf(text), requesterId: 'user' }
    });
    expect(answerOf(await user.call(text)).error.code).toBe('REQUEST_CONFLICT');
    const none = harness({ expired: true });
    expect(answerOf(await none.call(text)).error).toEqual({
      code: 'OPERATION_EXPIRED',
      message: REDIS_OPERATION_EXPIRED_TEXT
    });
    expect(REDIS_OPERATION_EXPIRED_TEXT).toContain('check the keys');
  });

  it('an ID the registry no longer keeps answers its receipt through the run, with no review', async () => {
    const text = 'DEL a b';
    const kept = harness({ review: true, receipt: { submittedDigest: await digestOf(text) } });
    await kept.call(text, { mode: 'tab' });
    expect([kept.cards, kept.consoles]).toEqual([[], []]);
    expect(kept.runs).toHaveLength(1);
    const other = harness({ review: true, receipt: { submittedDigest: 'other' } });
    expect(answerOf(await other.call(text)).error.code).toBe('REQUEST_CONFLICT');
    expect(other.runs).toEqual([]);
  });

  it("a call its receipt or the registry answers reads no key's TYPE", async () => {
    const text = 'SET k v';
    const kept = harness({ types: ['hash'], receipt: { submittedDigest: await digestOf(text) } });
    await kept.call(text);
    expect(kept.runs).toHaveLength(1);
    expect(kept.reads).toEqual([]);
    const running = harness({ types: ['hash'], known: true });
    await running.call(text);
    expect(running.runs).toHaveLength(1);
    expect(running.reads).toEqual([]);
    // A new call reads them.
    const fresh = harness({ types: ['none'] });
    await fresh.call(text);
    expect(fresh.reads).toEqual([1]);
  });

  it("a read under an expired write's ID conflicts and runs nothing, with no review", async () => {
    const receipt = { submittedDigest: await digestOf('SET k v') };
    const asked = harness({ policy: 'ask', review: true, receipt });
    expect(answerOf(await asked.call('GET k', { mode: 'tab' })).error.code).toBe(
      'REQUEST_CONFLICT'
    );
    expect([asked.runs, asked.cards, asked.consoles, asked.answered]).toEqual([[], [], [], []]);
    const restarted = harness({ expired: true, receipt });
    expect(answerOf(await restarted.call('GET k')).error.code).toBe('REQUEST_CONFLICT');
    expect([restarted.runs, restarted.answered]).toEqual([[], []]);
  });
});

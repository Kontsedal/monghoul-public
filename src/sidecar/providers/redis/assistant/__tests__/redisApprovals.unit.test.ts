import { describe, expect, it } from 'bun:test';
import type { MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import { REDIS_REVIEW_LABELS } from '@shared/providers/redis/redisWriteReview';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import type {
  CommandRunInput,
  CommandRunProfile
} from '@sidecar/providers/command/commandProviders';
import { redisCommandAdaptersOf } from '@sidecar/providers/command/redisCommandAdapter';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';
import { providerRegistry } from '@sidecar/providers/providerRegistry';
import {
  approveRedisReview,
  CONSOLE_UNREADABLE_TEXT,
  editRefusedText,
  REDIS_OVERRIDE_NOT_TICKED_TEXT
} from '@sidecar/providers/redis/assistant/redisApprovals';
import {
  REDIS_BECAME_PROTECTED_TEXT,
  REDIS_EDIT_MADE_DESTRUCTIVE_TEXT,
  REDIS_EDIT_WRITES_PROTECTED_TEXT,
  REDIS_EDIT_WRITES_READ_ONLY_TEXT,
  REDIS_KEYS_CHANGED_TEXT,
  REDIS_KEYS_NOT_CHECKED_TEXT,
  REDIS_NOT_CHECKED_HINT
} from '@sidecar/providers/redis/assistant/redisAssistantWrite';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { rejection } from '@tests/helpers/rejection';

/**
 * The claim of an assistant's Redis command: each check before the claim leaves the review pending,
 * the edited text plans again with writes and must stay inside what the card showed, a protected
 * write needs the tick, and the claimed run is the user's, logged as MCP, settled with the result
 * an assistant reads. A write's run is reviewed and keeps the assistant's digest and the edit.
 */

const TEXTS = { stale: 'stale', changed: 'changed', targetChanged: 'target', noReview: 'none' };

const PROFILE: CommandRunProfile = {
  id: 'rd-1',
  providerId: 'redis',
  name: 'Sessions',
  target: {
    connectionId: 'rd-1',
    revision: 4,
    config: { queryTimeoutMs: 6000, accessMode: 'read-write' }
  },
  writeProtection: false
};

const tabOf = (text: string, more: Partial<RedisTab> = {}): RedisTab =>
  ({
    id: 't1',
    type: 'redis',
    connectionId: 'rd-1',
    providerId: 'redis',
    database: '0',
    view: 'console',
    origin: 'mcp',
    console: { text, requestRevision: 2 },
    ...more
  }) as RedisTab;

const digestOf = (text: string, revision = 4) =>
  writeConfirmationDigest({
    connectionId: 'rd-1',
    configRevision: revision,
    database: '0',
    code: text
  });

const simple = (text: string): RedisReply =>
  ({ kind: 'simple', bytes: new TextEncoder().encode(text) }) as RedisReply;

async function harness(
  options: {
    denied?: string;
    claimed?: boolean;
    status?: string;
    throws?: boolean;
    scope?: unknown;
    /** The profile's own fields over `PROFILE`. */
    profile?: Partial<CommandRunProfile>;
    /** The card's fields over the read card's. */
    approval?: Partial<MCPApprovalSummary>;
    /** The text the assistant sent, for the review's digest; `GET k` when absent. */
    submitted?: string;
    /** What the `TYPE` read answers, in order, or a read that throws; absent: `none` each. */
    types?: string[] | 'throws';
  } = {}
) {
  const runs: CommandRunInput[] = [];
  const claims: Record<string, unknown>[] = [];
  const settled: Record<string, unknown>[] = [];
  const reads: number[] = [];
  const profile = { ...PROFILE, ...options.profile };
  const [adapter] = redisCommandAdaptersOf(providerRegistry, {
    profile: async () => profile,
    read: async (_profile, request) => {
      reads.push(request.commands.length);
      const { types } = options;
      if (types === 'throws') throw new Error('connect ECONNREFUSED');
      return request.commands.map((_command, i) => simple(types?.[i] ?? 'none'));
    },
    run: async (input) => {
      runs.push(input);
      if (options.throws) throw new Error('connection reset by redis-host:6379');
      return {
        state: 'completed',
        operationId: input.operationId,
        target: { providerId: 'redis', connectionId: 'rd-1', configRevision: 4 },
        status: 'success',
        result: {
          version: 1,
          providerId: 'redis',
          operationId: input.operationId,
          requestDigest: 'the-digest',
          status: 'success',
          executedAt: '2026-11-02T04:00:00.000Z',
          executionTimeMs: 3,
          connectionTimeMs: 1,
          database: '0',
          command: 'GET',
          commandClass: 'read',
          completeness: { complete: true, reason: 'complete' }
        },
        published: true
      };
    }
  });
  const deps = {
    queryRunCoordinator: { authorize: () => options.denied },
    ...(options.scope === undefined ? {} : { scope: () => options.scope }),
    approvalBroker: {
      claimQuery: (_id: string, claim: Record<string, unknown>) => {
        claims.push(claim);
        return options.claimed === false
          ? { claimed: false, approval: { status: options.status ?? 'rejected' } }
          : { claimed: true };
      },
      settleClaimedQuery: async (_id: string, settle: Record<string, unknown>) => {
        settled.push(settle);
      }
    },
    ...(adapter?.run ? { run: adapter.run } : {})
  } as unknown as Parameters<typeof approveRedisReview>[0];
  const approval = {
    id: 'ap-1',
    connectionId: 'rd-1',
    dbName: '0',
    configRevision: 4,
    risk: 'write',
    submittedDigest: 'the-assistant-digest',
    reviewDigest: await digestOf(options.submitted ?? 'GET k'),
    ...options.approval
  } as MCPApprovalSummary;
  const approve = async (
    tab: RedisTab,
    expectedDigest: string,
    expectedRequestRevision = 2,
    overrideWriteProtection = false
  ) =>
    approveRedisReview(
      deps,
      {
        approval,
        tab,
        operationId: 'GEN.rd-9',
        expectedDigest,
        expectedRequestRevision,
        overrideWriteProtection
      },
      TEXTS
    );
  /** The approval of the console's own text, at the revision the user saw. */
  const approveText = async (text: string, overrideWriteProtection = false) =>
    approve(tabOf(text), await digestOf(text), 2, overrideWriteProtection);
  return { deps, runs, claims, settled, reads, approve, approveText };
}

/** The refusal of a promise, with its TRPC code. */
const refusalOf = async (call: Promise<unknown>) =>
  (await rejection(call)) as Error & { code?: string };

const DEL_MANY = REDIS_REVIEW_LABELS['del-many'];

describe('approveRedisReview', () => {
  it('claims the review and runs the stored text as the user, logged as MCP', async () => {
    const t = await harness();
    const digest = await digestOf('GET k');
    expect(await t.approve(tabOf('GET k'), digest)).toEqual({
      state: 'accepted',
      operationId: 'GEN.rd-9'
    });
    expect(t.claims).toEqual([{ modifiedByUser: false, executedDigest: digest }]);
    expect(t.runs[0]).toMatchObject({
      operationId: 'GEN.rd-9',
      tabId: 't1',
      request: { providerId: 'redis', kind: 'command', database: '0', text: 'GET k' },
      origin: 'mcp',
      owner: { kind: 'user' },
      authorization: { kind: 'mcp', scope: { connectionId: 'rd-1', database: '0' } },
      policy: { command: 'GET', logOrigin: 'mcp', requestRevision: 2 },
      executionOptions: { resultLimit: 10_000, timeoutMs: 6000 },
      reviewClaim: true
    });
    await Bun.sleep(0);
    // The assistant reads the settled answer: no request digest.
    expect(t.settled[0]).toMatchObject({ outcome: 'success', durationMs: 3 });
    expect(JSON.stringify(t.settled[0])).not.toContain('the-digest');
  });

  it("an edit is the user's: the claim says so and keeps no digest of it", async () => {
    const t = await harness();
    const digest = await digestOf('GET other');
    await t.approve(tabOf('GET other'), digest);
    expect(t.claims).toEqual([{ modifiedByUser: true }]);
    expect(t.runs[0]?.request.text).toBe('GET other');
  });

  it('refuses, and claims nothing, at each check before the claim', async () => {
    const digest = await digestOf('GET k');
    const cases: [string, () => Promise<unknown>, string][] = [];
    const t = await harness();
    cases.push(['target', () => t.approve(tabOf('GET k', { database: '1' }), digest), 'target']);
    cases.push(['revision', () => t.approve(tabOf('GET k'), digest, 1), 'changed']);
    cases.push(['digest', () => t.approve(tabOf('GET k'), 'f'.repeat(64)), 'changed']);
    cases.push([
      'keys tab',
      () => t.approve(tabOf('GET k', { view: 'keys' }), digest),
      CONSOLE_UNREADABLE_TEXT
    ]);
    cases.push([
      'unreadable',
      () => t.approve(tabOf('GET k', { unavailable: 'unreadable' } as never), digest),
      CONSOLE_UNREADABLE_TEXT
    ]);
    cases.push([
      'connection',
      () => t.approve(tabOf('GET k', { connectionId: 'rd-2' }), digest),
      'target'
    ]);
    for (const [name, call, message] of cases) {
      expect((await rejection(call())).message, name).toBe(message);
    }
    const denied = await harness({ denied: 'Out of MCP scope' });
    expect((await rejection(denied.approve(tabOf('GET k'), digest))).message).toBe(
      'Out of MCP scope'
    );
    // A profile edited after the review: its revision is not the captured one.
    const stale = await harness();
    (stale.deps as unknown as { run: { profile: () => Promise<CommandRunProfile> } }).run.profile =
      async () => ({ ...PROFILE, target: { ...PROFILE.target, revision: 5 } });
    expect((await rejection(stale.approve(tabOf('GET k'), digest))).message).toBe('stale');
    // A profile whose password is not saved: the user types it and approves again.
    const locked = await harness();
    (locked.deps as unknown as { run: { profile: () => Promise<CommandRunProfile> } }).run.profile =
      async () => {
        throw new PasswordRequiredError('rd-1');
      };
    expect(await rejection(locked.approve(tabOf('GET k'), digest))).toBeInstanceOf(
      PasswordRequiredError
    );
    // An edit to a read of the whole server under an allowlist of some databases.
    const scoped = await harness({
      scope: { mode: 'selected', connections: [{ connectionId: 'rd-1', databases: ['0'] }] }
    });
    const info = await rejection(scoped.approve(tabOf('INFO'), await digestOf('INFO')));
    expect((info as { code?: string }).code).toBe('FORBIDDEN');
    expect(info.message).toContain('INFO reads the whole server');
    const all = [t, denied, stale, locked, scoped];
    expect(all.flatMap((each) => each.claims)).toEqual([]);
    expect(all.flatMap((each) => each.runs)).toEqual([]);
  });

  it('an edit to a refused command is refused with the reason, and the review stays', async () => {
    for (const text of ['FLUSHALL', 'SELECT 1', 'MOVE k 1', 'GET a\nGET b']) {
      const t = await harness();
      const error = await refusalOf(t.approveText(text));
      expect(error.code, text).toBe('BAD_REQUEST');
      // The words say what to do.
      expect(error.message, text).toMatch(/^The edited command is refused: .+ Undo the edit/);
      expect(t.claims, text).toEqual([]);
    }
  });

  it("an edit to a plain write runs as a reviewed write with the assistant's digest and the edit", async () => {
    const t = await harness();
    await t.approveText('SET k v');
    // The edit is the user's: no digest of it in the claim.
    expect(t.claims).toEqual([{ modifiedByUser: true }]);
    // The claim read the key's type before it claimed.
    expect(t.reads).toEqual([1]);
    expect(t.runs[0]).toMatchObject({
      owner: { kind: 'user' },
      authorization: { kind: 'mcp' },
      policy: {
        commandClass: 'write',
        command: 'SET',
        logOrigin: 'mcp',
        requestRevision: 2,
        destructive: false,
        reviewed: true,
        submittedDigest: 'the-assistant-digest',
        modifiedByUser: true
      }
    });
  });

  it('an unedited destructive card runs once, reviewed and destructive', async () => {
    const t = await harness({
      submitted: 'DEL a b',
      approval: { risk: 'destructive', destructiveHints: [DEL_MANY] }
    });
    await t.approveText('DEL a b');
    expect(t.claims).toEqual([
      { modifiedByUser: false, executedDigest: await digestOf('DEL a b') }
    ]);
    expect(t.runs[0]?.policy).toMatchObject({
      command: 'DEL',
      destructive: true,
      reviewed: true,
      submittedDigest: 'the-assistant-digest',
      modifiedByUser: false
    });
  });

  it('an edit the card does not cover is refused before the claim, and the review stays', async () => {
    const cases: [string, Awaited<ReturnType<typeof harness>>, string][] = [
      // A read card does not cover a DEL of two keys.
      ['DEL a b', await harness(), REDIS_EDIT_MADE_DESTRUCTIVE_TEXT],
      // A SET over a hash replaces it, and the read card did not say so.
      ['SET h x', await harness({ types: ['hash'] }), REDIS_EDIT_MADE_DESTRUCTIVE_TEXT],
      // A key the claim could not read is not checked, so the read card does not cover it.
      ['SET k v', await harness({ types: 'throws' }), REDIS_EDIT_MADE_DESTRUCTIVE_TEXT],
      // A DEL card does not cover an LTRIM.
      [
        'LTRIM l 0 0',
        await harness({ approval: { risk: 'destructive', destructiveHints: [DEL_MANY] } }),
        REDIS_EDIT_MADE_DESTRUCTIVE_TEXT
      ],
      [
        'SET k v',
        await harness({
          profile: {
            target: {
              ...PROFILE.target,
              config: { ...PROFILE.target.config, accessMode: 'read-only' }
            }
          }
        }),
        REDIS_EDIT_WRITES_READ_ONLY_TEXT
      ],
      // A protected profile and a card with no notice.
      [
        'SET k v',
        await harness({ profile: { writeProtection: true } }),
        REDIS_EDIT_WRITES_PROTECTED_TEXT
      ]
    ];
    for (const [text, t, message] of cases) {
      const error = await refusalOf(t.approveText(text, true));
      expect(error.code, message).toBe('BAD_REQUEST');
      expect(error.message, text).toBe(message);
      expect(t.claims, text).toEqual([]);
      expect(t.runs, text).toEqual([]);
    }
  });

  it('an unedited text refused after a change on the server or the profile says so, not "edited"', async () => {
    const cases: [string, Awaited<ReturnType<typeof harness>>, string][] = [
      // Another client made the key a hash after the card opened.
      [
        'SET h x',
        await harness({ submitted: 'SET h x', types: ['hash'] }),
        REDIS_KEYS_CHANGED_TEXT
      ],
      // The claim could not read the keys again.
      [
        'SET k v',
        await harness({ submitted: 'SET k v', types: 'throws' }),
        REDIS_KEYS_NOT_CHECKED_TEXT
      ],
      // The user turned on write protection after the card opened with no notice.
      [
        'SET k v',
        await harness({ submitted: 'SET k v', profile: { writeProtection: true } }),
        REDIS_BECAME_PROTECTED_TEXT
      ]
    ];
    for (const [text, t, message] of cases) {
      const error = await refusalOf(t.approveText(text, true));
      expect(error.code, message).toBe('BAD_REQUEST');
      expect(error.message, text).toBe(message);
      expect(error.message, text).not.toContain('edit');
      expect([t.claims, t.runs], text).toEqual([[], []]);
    }
  });

  it('a card that says the keys were not checked covers a SET over a hash', async () => {
    const t = await harness({
      types: ['hash'],
      approval: { risk: 'destructive', destructiveHints: [REDIS_NOT_CHECKED_HINT] }
    });
    await t.approveText('SET h x');
    expect(t.runs[0]?.policy).toMatchObject({ destructive: true, reviewed: true });
  });

  it('a write on a protected profile needs the tick before the claim; a read does not', async () => {
    const notice = {
      writeProtection: { connectionName: 'Sessions', target: '0', scope: 'database' as const }
    };
    const unticked = await harness({ profile: { writeProtection: true }, approval: notice });
    const error = await refusalOf(unticked.approveText('SET k v'));
    expect(error.code).toBe('FORBIDDEN');
    expect(error.message).toBe(REDIS_OVERRIDE_NOT_TICKED_TEXT);
    expect(unticked.claims).toEqual([]);

    const ticked = await harness({ profile: { writeProtection: true }, approval: notice });
    await ticked.approveText('SET k v', true);
    expect(ticked.runs[0]?.policy).toMatchObject({ commandClass: 'write', reviewed: true });

    // A read reads nothing of the keys and needs no tick.
    const read = await harness({ profile: { writeProtection: true } });
    await read.approveText('GET k');
    expect(read.runs[0]?.policy).toMatchObject({ commandClass: 'read' });
    expect(read.runs[0]?.policy).not.toHaveProperty('reviewed');
    expect(read.reads).toEqual([]);
  });

  it('a second click answers the run of the first; a decided review answers no review', async () => {
    const digest = await digestOf('GET k');
    const again = await harness({ claimed: false, status: 'executing' });
    expect(await again.approve(tabOf('GET k'), digest)).toEqual({
      state: 'accepted',
      operationId: 'GEN.rd-9'
    });
    expect(again.runs).toEqual([]);
    const decided = await harness({ claimed: false, status: 'rejected' });
    expect((await rejection(decided.approve(tabOf('GET k'), digest))).message).toBe('none');
  });

  it('a run that throws settles the review with fixed words, never its message', async () => {
    const t = await harness({ throws: true });
    await t.approve(tabOf('GET k'), await digestOf('GET k'));
    await Bun.sleep(0);
    expect(t.settled[0]).toMatchObject({ outcome: 'error' });
    expect(JSON.stringify(t.settled[0])).not.toContain('redis-host');
    expect(editRefusedText('x.')).toBe(
      'The edited command is refused: x. Undo the edit to approve the request.'
    );
  });
});

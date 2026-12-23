/**
 * The key-value test engine: an in-memory command engine that proves the command seam with no
 * Redis. Its adapter goes in the runtime's command table through `createTestApp`'s
 * `commandAdapters`; its executor registers on the runtime's real coordinator, and its writes keep
 * their receipts in the real receipts model. No production registry holds it
 * (`commandDispatchAudit.unit.test.ts`).
 *
 * Its commands, a Redis-like subset: `SCAN <cursor>` (two keys a page, cursor `0` at the end),
 * `GET <key>`, `SET <key> <value>` (a write with a receipt) and `FLUSHDB` (a destructive write).
 * `SUBSCRIBE`, `MONITOR` and anything else are refused, as the real table refuses them.
 *
 * A run's result is a `RedisResult`: the engine is on the outcome's target. The routes, the review
 * route, MCP and the tab each add their cases on this helper.
 */

import { type CommandRequest, KV_TEST_PROVIDER_ID } from '@shared/providers/command/commandRequest';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import { REDIS_RESULT_VERSION, type RedisResult } from '@shared/providers/redis/redisResult';
import type {
  CommandProviderAdapter,
  CommandRunProfile
} from '@sidecar/providers/command/commandProviders';
import { StatementNotSupportedError } from '@sidecar/providers/providerUnavailable';
import type { QueryRunCoordinator } from '@sidecar/providers/run/queryRunCoordinator';
import type {
  ProviderRunContext,
  QueryExecutor,
  QueryRunInput
} from '@sidecar/providers/run/queryRunTypes';
import type { ProviderWriteReceiptsModel } from '@sidecar/providers/writes/providerWriteReceiptsModel';
import z from 'zod';

export const KV_TEST = KV_TEST_PROVIDER_ID;
export const KV_TEST_DATABASE = '0';

interface KvPolicy {
  commandClass: 'read' | 'write';
  command: string;
  logOrigin: 'user' | 'mcp';
  requestRevision?: number;
  reviewed?: boolean;
}

type KvInput = QueryRunInput<CommandRequest, KvPolicy, CommandRunProfile>;

/** A request of the test engine on its one database. */
export function kvTestRequest(text: string): CommandRequest {
  return { version: 1, providerId: KV_TEST, kind: 'command', database: KV_TEST_DATABASE, text };
}

const bulk = (text: string): RedisReplyJson => ({
  kind: 'bulk',
  bytes: { base64: Buffer.from(text, 'utf8').toString('base64'), size: Buffer.byteLength(text) }
});
const OK: RedisReplyJson = { kind: 'simple', bytes: { base64: 'T0s=', size: 2 } };

/** The engine's command table: the class of each command it runs. */
const COMMANDS: Record<string, { commandClass: 'read' | 'write'; destructive: boolean }> = {
  SCAN: { commandClass: 'read', destructive: false },
  GET: { commandClass: 'read', destructive: false },
  SET: { commandClass: 'write', destructive: false },
  FLUSHDB: { commandClass: 'write', destructive: true }
};

/** The test engine: its store, its adapter, the profile it runs as, and a run input builder. */
export function createTestKeyValueProvider(deps: {
  coordinator: QueryRunCoordinator;
  receipts: Pick<
    ProviderWriteReceiptsModel,
    'register' | 'markExecuting' | 'markCommitPending' | 'settle' | 'get'
  >;
}) {
  const store = new Map<string, string>(
    ['k1', 'k2', 'k3', 'k4', 'k5'].map((key, i) => [key, `v${i + 1}`])
  );

  const profileOf = (connectionId: string): CommandRunProfile => ({
    id: connectionId,
    providerId: KV_TEST,
    name: 'Key-value test',
    target: {
      connectionId,
      revision: 1,
      config: { queryTimeoutMs: 30_000, accessMode: 'read-write' }
    },
    writeProtection: false
  });

  const adapter: CommandProviderAdapter = {
    providerId: KV_TEST,
    displayName: 'Key-value test',
    requestSchema: z.strictObject({
      version: z.literal(1),
      providerId: z.literal(KV_TEST),
      kind: z.literal('command'),
      database: z.string(),
      text: z.string()
    }),
    run: {
      plan(text) {
        const name = text.trim().split(/\s+/)[0]?.toUpperCase() ?? '';
        const known = COMMANDS[name];
        if (!known) {
          throw new StatementNotSupportedError('unlisted-command', `${name} does not run here.`);
        }
        return { text: text.trim(), commands: 1, facts: { ...known, command: name } };
      },
      policyOf: (plan, logOrigin, requestRevision, reviewed): KvPolicy => ({
        commandClass: plan.facts.commandClass,
        command: plan.facts.command,
        logOrigin,
        ...(requestRevision === undefined ? {} : { requestRevision }),
        reviewed: reviewed === true
      }),
      reasons: (plan) => (plan.facts.destructive ? [{ code: 'flush', label: 'every key' }] : []),
      change: (plan) => ({ text: plan.text, command: plan.facts.command, commands: plan.commands }),
      profile: async (connectionId) => profileOf(connectionId),
      run: (input) => deps.coordinator.run(input as never) as never,
      receiptOf: (operationId) => deps.receipts.get(operationId)
    }
  };

  const base = (input: KvInput, operationId: string) => ({
    version: REDIS_RESULT_VERSION,
    // A command engine's result is a RedisResult; the engine is on the outcome's target.
    providerId: 'redis' as const,
    operationId,
    requestDigest: `kv:${input.request.text}`,
    executedAt: new Date().toISOString(),
    executionTimeMs: 1,
    connectionTimeMs: 0,
    database: input.request.database,
    command: input.policy.command,
    commandClass: input.policy.commandClass,
    ...(input.policy.requestRevision === undefined
      ? {}
      : { requestRevision: input.policy.requestRevision })
  });

  const complete = { complete: true, reason: 'complete' as const };

  const errorResult = (input: KvInput, code: string, message: string): RedisResult => ({
    ...base(input, input.operationId),
    status: 'error',
    completeness: complete,
    error: { code, message, retryable: false },
    ...(input.policy.commandClass === 'read' ? {} : { writeOutcome: 'not-dispatched' as const })
  });

  function read(input: KvInput, operationId: string): RedisResult {
    const [name, argument = ''] = input.request.text.split(/\s+/);
    let reply: RedisReplyJson;
    if (name?.toUpperCase() === 'SCAN') {
      const keys = [...store.keys()].sort();
      const from = Number(argument) || 0;
      const page = keys.slice(from, from + 2);
      const next = from + 2 >= keys.length ? 0 : from + 2;
      reply = {
        kind: 'array',
        items: [bulk(String(next)), { kind: 'array', items: page.map(bulk) }]
      };
    } else {
      const value = store.get(argument);
      reply = value === undefined ? { kind: 'null' } : bulk(value);
    }
    return { ...base(input, operationId), status: 'success', reply, completeness: complete };
  }

  /** The committed result a receipt answers for a repeat of its operation. */
  const recordedResult = (input: KvInput): RedisResult => ({
    ...base(input, input.operationId),
    status: 'success',
    reply: OK,
    completeness: complete,
    writeOutcome: 'committed'
  });

  function write(input: KvInput, operationId: string, ctx: ProviderRunContext): RedisResult {
    const text = input.request.text;
    const registered = deps.receipts.register({
      operationId,
      connectionId: input.profile.id,
      providerId: KV_TEST,
      requestDigest: `kv:${text}`,
      submittedDigest: `kv:${text}`,
      modifiedByUser: false,
      requesterId: input.origin === 'mcp' ? 'mcp' : 'user',
      targetConnectionId: input.profile.id,
      configRevision: input.profile.target.revision,
      targetDatabase: input.request.database,
      sourceTabId: input.tabId ?? null,
      origin: input.origin
    });
    if (!registered.registered) return recordedResult(input);
    deps.receipts.markExecuting(operationId);
    const [, key = '', value = ''] = text.split(/\s+/);
    if (input.policy.command === 'FLUSHDB') store.clear();
    else store.set(key, value);
    deps.receipts.markCommitPending(operationId);
    ctx.committing();
    deps.receipts.settle(operationId, 'committed', { command: input.policy.command });
    return {
      ...base(input, operationId),
      status: 'success',
      reply: OK,
      completeness: complete,
      writeOutcome: 'committed'
    };
  }

  const executor: QueryExecutor<
    CommandRequest,
    KvPolicy,
    CommandRunProfile,
    { status: 'success' | 'error' | 'cancelled' | 'unknown'; result: RedisResult }
  > = {
    providerId: KV_TEST,
    describe: () => ({ title: 'Key-value test', progress: 'Running' }),
    digest: (input) => `kv:${input.request.text}`,
    refuse: () => undefined,
    refusalResult: (input, message) => errorResult(input, 'CAPABILITY_UNAVAILABLE', message),
    failedResult: (input, message) => errorResult(input, 'QUERY_FAILED', message),
    isWrite: (input) => input.policy.commandClass !== 'read',
    recorded(input) {
      if (!deps.receipts.get(input.operationId)) return undefined;
      return { status: 'success', result: recordedResult(input) };
    },
    async execute(input, ctx) {
      const result =
        input.policy.commandClass === 'read'
          ? read(input, ctx.operationId)
          : write(input, ctx.operationId, ctx);
      return { status: result.status, result };
    },
    storesDocuments: () => false,
    logStart: (input) => ({
      providerId: KV_TEST,
      origin: input.policy.logOrigin,
      target: {
        kind: 'saved',
        version: 1,
        profileId: input.profile.id,
        configRevision: input.configRevision,
        label: 'Key-value test'
      },
      request: input.request,
      ...(input.policy.commandClass === 'read' ? {} : { command: input.policy.command })
    }),
    logFinish: async (_input, outcome, { durationMs }) =>
      outcome.status === 'success'
        ? {
            state: 'success',
            durationMs,
            counts: {
              returned: String(
                outcome.result.reply?.kind === 'array' ? outcome.result.reply.items.length : 1
              )
            },
            responseCapture: 'suppressed'
          }
        : {
            state: outcome.status,
            durationMs,
            error: {
              code: outcome.result.error?.code ?? 'QUERY_FAILED',
              message: outcome.result.error?.message ?? 'failed'
            }
          },
    track: () => {}
  };
  deps.coordinator.register(executor as never);

  /** The run input of `text` on a connection, as a route builds it from the adapter's plan. */
  function input(connectionId: string, text: string, operationId: string): KvInput {
    const run = adapter.run;
    if (!run) throw new Error('the test engine has a run');
    const plan = run.plan(text, { database: KV_TEST_DATABASE, caller: 'user' });
    return {
      operationId,
      profile: profileOf(connectionId),
      configRevision: 1,
      request: kvTestRequest(plan.text),
      origin: 'user',
      owner: { kind: 'user' },
      policy: run.policyOf(plan, 'user') as KvPolicy,
      authorization: { kind: 'user' },
      executionOptions: { resultLimit: 1000, timeoutMs: 30_000 },
      publication: 'query-result'
    };
  }

  return { adapter, store, profileOf, input };
}

import { describe, expect, it } from 'bun:test';
import {
  type RedisBytes,
  type RedisReplyJson,
  redisBytesCut
} from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { RESULT_API_VERSION } from '@shared/providers/resultEnvelope';
import type { WriteReceipt } from '@shared/providers/writeReceipts';
import { projectRedisResult } from '@sidecar/providers/assistant/resultProjection';
import { OperationRegistry } from '@sidecar/providers/run/operationRegistry';
import {
  type AvailableRead,
  createOperationResults,
  resultErrorText,
  resultOutcome
} from '@sidecar/providers/run/operationResults';
import type { AnyCoordinatedOutcome } from '@sidecar/providers/run/queryRunCoordinator';

/**
 * A Redis result in the operation results and its MCP answer: a kept Redis outcome reads as a Redis
 * result, its envelope leaves the grid's table out, and an answer over the budget keeps whole
 * top-level items, a map's whole pairs.
 */

const bulk = (text: string): RedisReplyJson => ({
  kind: 'bulk',
  bytes: { base64: Buffer.from(text).toString('base64'), size: Buffer.byteLength(text) }
});

const result = (over: Partial<RedisResult> = {}): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-rd',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-10-31T00:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 0,
  database: '0',
  command: 'LRANGE',
  commandClass: 'read',
  reply: { kind: 'array', items: [bulk('a'), bulk('b')] },
  table: {
    kind: 'tabular',
    columns: [
      {
        id: 'c0',
        ordinal: 0,
        name: 'value',
        typeName: 'bulk',
        format: 'redis-text',
        category: 'text'
      }
    ],
    rows: [['a'], ['b']],
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  },
  completeness: { complete: true, reason: 'complete' },
  ...over
});

const BASE = {
  apiVersion: RESULT_API_VERSION,
  operationId: 'op-rd',
  providerId: 'redis',
  payloadAvailability: 'live' as const
};

/** An envelope's reply, for a case that reads into it. */
const replyOf = (envelope: ReturnType<typeof projectRedisResult>): unknown =>
  envelope.result?.reply;

const TARGET = {
  providerId: 'redis',
  connectionId: 'c1',
  database: '0',
  configRevision: 2,
  tabId: 't1'
};

function harness(held?: RedisResult) {
  const registry = new OperationRegistry<AnyCoordinatedOutcome>();
  const results = createOperationResults({
    queryRunCoordinator: { registry, runningTarget: () => undefined },
    workspaceModel: {
      findResultOfOperation: async () => undefined,
      providerTabRuns: { heldResult: async () => undefined },
      // A console's stored result.
      redisTabRuns: {
        heldResult: async (operationId: string) =>
          held && held.operationId === operationId
            ? { tabId: 't1', connectionId: 'c1', database: '4', result: held }
            : undefined
      }
    }
  });
  return { registry, results };
}

describe("a console's stored result after the registry dropped the outcome", () => {
  it('answers stored, with no request digest and the target of the console', async () => {
    const read = await harness(result({ operationId: 'op-old' })).results.read('op-old');
    expect(read).toMatchObject({
      kind: 'available',
      providerId: 'redis',
      payloadAvailability: 'stored',
      status: 'success',
      target: { providerId: 'redis', connectionId: 'c1', database: '4' },
      result: { operationId: 'op-old', requestDigest: '' }
    });
  });

  it('a profile that keeps no result data on disk answers suppressed, with the status', async () => {
    const withheld = { ...result({ operationId: 'op-old' }), rowsWithheld: true as const };
    const read = await harness(withheld).results.read('op-old');
    expect(read).toMatchObject({ payloadAvailability: 'suppressed', status: 'success' });
    expect(read).not.toHaveProperty('result');
  });

  it("another operation is not that console's", async () => {
    const read = await harness(result({ operationId: 'op-old' })).results.read('op-other');
    expect(read).toMatchObject({ kind: 'unknown' });
  });
});

describe('a Redis outcome in the operation results', () => {
  it('a kept Redis outcome reads as a Redis result; its envelope has no table', async () => {
    const h = harness();
    h.registry.admit('op-rd', 'd');
    h.registry.settle(
      'op-rd',
      {
        state: 'completed',
        operationId: 'op-rd',
        target: TARGET,
        status: 'success',
        result: result(),
        published: true
      } as AnyCoordinatedOutcome,
      true
    );
    const read = await h.results.read('op-rd');
    expect(read).toMatchObject({
      kind: 'available',
      providerId: 'redis',
      payloadAvailability: 'live',
      target: { connectionId: 'c1', database: '0', configRevision: 2, tabId: 't1' }
    });
    const envelope = h.results.envelope(read as AvailableRead);
    expect(envelope.providerId).toBe('redis');
    expect(envelope.projection).toEqual({ complete: true });
    expect(envelope.result && 'table' in envelope.result).toBe(false);
    expect(envelope.result).toMatchObject({ providerId: 'redis', reply: { kind: 'array' } });
  });

  it("an error answers the server's message, and the outcome is an error", () => {
    const failed = result({
      status: 'error',
      reply: undefined,
      table: undefined,
      error: {
        code: 'QUERY_FAILED',
        message: 'WRONGTYPE Operation against a key',
        retryable: false,
        prefix: 'WRONGTYPE'
      }
    });
    const read = {
      kind: 'available',
      operationId: 'op-rd',
      target: { connectionId: 'c1' },
      payloadAvailability: 'live',
      providerId: 'redis',
      result: failed
    } as AvailableRead;
    expect(resultErrorText(read)).toBe('WRONGTYPE Operation against a key');
    expect(resultOutcome(read)).toBe('error');
  });
});

describe('projectRedisResult', () => {
  it('leaves the table out and keeps a small reply whole; undefined is not complete', () => {
    const stored = result();
    const envelope = projectRedisResult(BASE, stored);
    expect(envelope.projection).toEqual({ complete: true });
    expect(envelope.result).toEqual({ ...stored, table: undefined, ...{} } as never);
    expect(stored.table).toBeDefined();
    expect(projectRedisResult(BASE, undefined).projection).toEqual({ complete: false });
  });

  it('over the budget it keeps whole leading items and counts the rest', () => {
    const items = Array.from({ length: 2000 }, (_, i) => bulk(`value-${i}-${'x'.repeat(40)}`));
    const stored = result({ reply: { kind: 'array', items } });
    const envelope = projectRedisResult(BASE, stored, 20_000);
    expect(Buffer.byteLength(JSON.stringify(envelope))).toBeLessThanOrEqual(20_000);
    const kept = envelope.result?.reply?.kind === 'array' ? envelope.result.reply.items : [];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).toEqual(items.slice(0, kept.length));
    expect(envelope.projection).toEqual({
      complete: false,
      reason: 'output-limit',
      omittedItems: 2000 - kept.length
    });
  });

  it("keeps a map's whole pairs", () => {
    const entries: [RedisReplyJson, RedisReplyJson][] = Array.from({ length: 500 }, (_, i) => [
      bulk(`field-${i}`),
      bulk('v'.repeat(60))
    ]);
    const envelope = projectRedisResult(BASE, result({ reply: { kind: 'map', entries } }), 8_000);
    const kept = envelope.result?.reply?.kind === 'map' ? envelope.result.reply.entries : [];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).toEqual(entries.slice(0, kept.length));
    expect(envelope.projection.omittedItems).toBe(500 - kept.length);
  });

  it('one string over the budget keeps the start that fits and its whole size', () => {
    const big = result({ reply: bulk('x'.repeat(50_000)) });
    const whole = projectRedisResult(BASE, big, 10_000);
    expect(JSON.stringify(whole).length).toBeLessThanOrEqual(10_000);
    const bytes = (replyOf(whole) as { bytes: RedisBytes }).bytes;
    expect(bytes.size).toBe(50_000);
    expect(redisBytesCut(bytes)).toBe(true);
    // Close to the budget: the start is most of what fits, all of it the value's own bytes.
    const start = Buffer.from(bytes.base64, 'base64').toString();
    expect(start.length).toBeGreaterThan(6000);
    expect(start.replaceAll('x', '')).toBe('');
    expect(whole.projection).toEqual({ complete: false, reason: 'output-limit' });
    // A container's first item, and a map's first value, are cut the same way.
    const firstTooBig = result({
      reply: { kind: 'array', items: [bulk('y'.repeat(50_000)), bulk('z')] }
    });
    const envelope = projectRedisResult(BASE, firstTooBig, 10_000);
    const first = (replyOf(envelope) as { items: { bytes: RedisBytes }[] }).items;
    expect(first).toHaveLength(1);
    expect(redisBytesCut(first[0]?.bytes as RedisBytes)).toBe(true);
    expect(envelope.projection).toEqual({
      complete: false,
      reason: 'output-limit',
      omittedItems: 1
    });
    const map = projectRedisResult(
      BASE,
      result({ reply: { kind: 'map', entries: [[bulk('k'), bulk('v'.repeat(50_000))]] } }),
      10_000
    );
    const [[, value]] = (replyOf(map) as { entries: [unknown, { bytes: RedisBytes }][] })
      .entries as [[unknown, { bytes: RedisBytes }]];
    expect(value.bytes.size).toBe(50_000);
    expect(JSON.stringify(map).length).toBeLessThanOrEqual(10_000);
  });

  it('a reply with no string to cut is left out when it does not fit', () => {
    const numbers = result({
      reply: { kind: 'array', items: [{ kind: 'array', items: [bulk('n'.repeat(50_000))] }] }
    });
    const envelope = projectRedisResult(BASE, numbers, 10_000);
    expect(envelope.result?.reply).toEqual({ kind: 'array', items: [] });
    expect(envelope.projection).toMatchObject({ omittedItems: 1 });
    // Not one byte fits: the result is left out.
    expect(projectRedisResult(BASE, result({ reply: bulk('x'.repeat(50_000)) }), 50)).toEqual({
      ...BASE,
      projection: { complete: false, reason: 'output-limit' }
    });
  });
});

describe("a Redis write's receipt in the operation results", () => {
  const receipt = (over: Partial<WriteReceipt> = {}): WriteReceipt => ({
    operationId: 'op-w',
    connectionId: 'c1',
    providerId: 'redis',
    requestDigest: 'executed',
    submittedDigest: 'assistant',
    modifiedByUser: false,
    requesterId: 'mcp',
    targetConnectionId: 'c1',
    configRevision: 2,
    targetDatabase: '8',
    sourceTabId: null,
    origin: 'mcp',
    phase: 'committed',
    command: 'SET',
    affectedRows: null,
    createdAt: 0,
    updatedAt: 0,
    ...over
  });

  function withReceipt(stored: WriteReceipt | null, held?: RedisResult) {
    const registry = new OperationRegistry<AnyCoordinatedOutcome>();
    const results = createOperationResults({
      queryRunCoordinator: { registry, runningTarget: () => undefined },
      workspaceModel: {
        findResultOfOperation: async () => undefined,
        providerTabRuns: { heldResult: async () => undefined },
        redisTabRuns: {
          heldResult: async (operationId: string) =>
            held && held.operationId === operationId
              ? { tabId: 't1', connectionId: 'c1', database: '8', result: held }
              : undefined
        }
      },
      writeReceipts: { get: (operationId) => (operationId === stored?.operationId ? stored : null) }
    });
    return { registry, results };
  }

  it("answers expired from the receipt, with the phase's result, no digest and who sent it", async () => {
    const read = await withReceipt(receipt()).results.read('op-w');
    expect(read).toMatchObject({
      kind: 'available',
      providerId: 'redis',
      payloadAvailability: 'expired',
      status: 'success',
      target: { connectionId: 'c1', database: '8' },
      result: {
        operationId: 'op-w',
        requestDigest: '',
        command: 'SET',
        commandClass: 'write',
        writeOutcome: 'committed'
      },
      receipt: { submittedDigest: 'assistant', executedDigest: 'assistant', modifiedByUser: false }
    });
    const unknown = await withReceipt(receipt({ phase: 'executing' })).results.read('op-w');
    expect(unknown).toMatchObject({
      status: 'unknown',
      result: { writeOutcome: 'unknown', error: { code: 'WRITE_OUTCOME_UNKNOWN' } }
    });
    // Its envelope is Redis's, with no reply.
    const envelope = withReceipt(receipt()).results.envelope(read as AvailableRead);
    expect(envelope).toMatchObject({ providerId: 'redis', payloadAvailability: 'expired' });
    expect(envelope.result).not.toHaveProperty('reply');
  });

  it("an edited write shows no executed digest, and the user's own write names no requester", async () => {
    const edited = await withReceipt(receipt({ modifiedByUser: true })).results.read('op-w');
    expect(edited).toMatchObject({
      receipt: { submittedDigest: 'assistant', modifiedByUser: true }
    });
    expect((edited as AvailableRead).receipt).not.toHaveProperty('executedDigest');
    const user = await withReceipt(
      receipt({ requesterId: 'user', origin: 'user', submittedDigest: 'executed' })
    ).results.read('op-w');
    expect(user).toMatchObject({ payloadAvailability: 'expired', result: { requestDigest: '' } });
    expect(user).not.toHaveProperty('receipt');
  });

  it("a deleted profile's receipt answers nothing", async () => {
    const read = await withReceipt(receipt({ connectionId: null })).results.read('op-w');
    expect(read).toEqual({ kind: 'unknown', operationId: 'op-w' });
  });

  it("a kept outcome and a console's stored result carry the receipt's facts", async () => {
    const kept = withReceipt(receipt());
    kept.registry.admit('op-w', 'd');
    kept.registry.settle(
      'op-w',
      {
        state: 'completed',
        operationId: 'op-w',
        target: TARGET,
        status: 'success',
        result: result({ operationId: 'op-w', commandClass: 'write', writeOutcome: 'committed' }),
        published: true
      } as AnyCoordinatedOutcome,
      true
    );
    expect(await kept.results.read('op-w')).toMatchObject({
      payloadAvailability: 'live',
      receipt: { submittedDigest: 'assistant', executedDigest: 'assistant', modifiedByUser: false }
    });
    const stored = withReceipt(
      receipt({ modifiedByUser: true }),
      result({ operationId: 'op-w', commandClass: 'write' })
    );
    const read = await stored.results.read('op-w');
    expect(read).toMatchObject({
      payloadAvailability: 'stored',
      receipt: { submittedDigest: 'assistant', modifiedByUser: true }
    });
    const withheld = withReceipt(receipt(), {
      ...result({ operationId: 'op-w', commandClass: 'write' }),
      rowsWithheld: true
    });
    expect(await withheld.results.read('op-w')).toMatchObject({
      payloadAvailability: 'suppressed',
      receipt: { submittedDigest: 'assistant' }
    });
    // A read has no receipt and names none.
    expect(
      await harness(result({ operationId: 'op-old' })).results.read('op-old')
    ).not.toHaveProperty('receipt');
  });
});

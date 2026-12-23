import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { StatementNotSupportedError } from '@sidecar/providers/providerUnavailable';
import { createTestKeyValueProvider, KV_TEST } from '@tests/helpers/app/testKeyValueProvider';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * A command engine through the server path: the test engine in the runtime's command table, its
 * scan, its read, its write with a receipt, its refusal, the review facts it hands over, and the
 * log row. The coordinator, the receipts model and the log are the app's own; only the engine is
 * the test's. The routes, the review route, MCP and the tab add their cases here.
 */

let app: TestApp;
let provider: ReturnType<typeof createTestKeyValueProvider>;
let connectionId: string;

beforeEach(async () => {
  app = await createTestApp(`kv-test-${Math.random().toString(36).slice(2, 8)}`, {
    commandAdapters: ({ queryRunCoordinator, models }) => {
      provider = createTestKeyValueProvider({
        coordinator: queryRunCoordinator,
        receipts: models.writeReceipts
      });
      return [provider.adapter];
    }
  });
  // A receipt names its profile, so the engine's connection row exists.
  connectionId = seedConnection(app, { name: 'Cache', uri: 'kv-test://mem', providerId: KV_TEST });
});
afterEach(async () => {
  await app.cleanup();
});

/** One run through the runtime's table, not through the helper. */
async function run(text: string, operationId: string) {
  const engine = app.commandProviders.of(KV_TEST)?.run;
  if (!engine) throw new Error('the table holds no test engine');
  const outcome = await engine.run(provider.input(connectionId, text, operationId));
  if (outcome.state !== 'completed') throw new Error(`refused: ${outcome.message}`);
  return outcome;
}

const textOf = (reply: RedisReplyJson | undefined): string | null =>
  reply && 'bytes' in reply ? Buffer.from(reply.bytes.base64, 'base64').toString('utf8') : null;

/** The cursor and the keys of a SCAN reply. */
function page(result: RedisResult): { cursor: string | null; keys: (string | null)[] } {
  const reply = result.reply;
  if (reply?.kind !== 'array') throw new Error('no array');
  const keys = reply.items[1];
  return {
    cursor: textOf(reply.items[0]),
    keys: keys?.kind === 'array' ? keys.items.map(textOf) : []
  };
}

describe('the key-value test engine through the command path', () => {
  it("is in the runtime's command table", () => {
    // Redis's adapter comes first, from the registry; it has no run yet.
    expect(app.commandProviders.ids).toEqual(['redis', KV_TEST]);
    expect(app.commandProviders.of(KV_TEST)?.displayName).toBe('Key-value test');
  });

  it('scans the keys page by page, to a cursor of 0, and names its engine on the target', async () => {
    const first = await run('SCAN 0', 'op-scan-1');
    expect(first.status).toBe('success');
    expect(first.target.providerId).toBe(KV_TEST);
    expect(first.result).toMatchObject({ commandClass: 'read', command: 'SCAN', database: '0' });
    expect(page(first.result)).toEqual({ cursor: '2', keys: ['k1', 'k2'] });
    expect(page((await run('SCAN 2', 'op-scan-2')).result)).toEqual({
      cursor: '4',
      keys: ['k3', 'k4']
    });
    expect(page((await run('SCAN 4', 'op-scan-3')).result)).toEqual({ cursor: '0', keys: ['k5'] });
  });

  it('reads a value as bytes, and a missing key as null', async () => {
    expect(textOf((await run('GET k1', 'op-get-1')).result.reply)).toBe('v1');
    expect((await run('GET missing', 'op-get-2')).result.reply).toEqual({ kind: 'null' });
  });

  it('runs a write once with its receipt; the same operation answers from the receipt', async () => {
    const write = await run('SET k9 v9', 'op-set');
    expect(write.result).toMatchObject({ writeOutcome: 'committed', commandClass: 'write' });
    expect(app.runtime.writeReceipts.get('op-set')).toMatchObject({
      providerId: KV_TEST,
      phase: 'committed',
      command: 'SET'
    });
    expect(provider.store.get('k9')).toBe('v9');
    provider.store.delete('k9');
    const again = await run('SET k9 v9', 'op-set');
    expect(again.result).toMatchObject({ writeOutcome: 'committed' });
    // The receipt answered: the write did not run a second time.
    expect(provider.store.has('k9')).toBe(false);
  });

  it('refuses an unlisted command before any run', () => {
    const plan = app.commandProviders.of(KV_TEST)?.run?.plan;
    if (!plan) throw new Error('no plan');
    const options = { database: '0', caller: 'user' as const };
    for (const text of ['SUBSCRIBE news', 'MONITOR', 'KEYS *']) {
      let refused: unknown;
      try {
        plan(text, options);
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(StatementNotSupportedError);
      expect((refused as StatementNotSupportedError).reason).toBe('unlisted-command');
    }
    expect(app.sqlite.query('SELECT count(*) AS n FROM operation_logs').get()).toEqual({ n: 0 });
  });

  it('hands a destructive write its review facts', () => {
    const engine = app.commandProviders.of(KV_TEST)?.run;
    if (!engine) throw new Error('no run');
    const plan = engine.plan('FLUSHDB', { database: '0', caller: 'user' });
    expect(plan.facts).toEqual({ commandClass: 'write', command: 'FLUSHDB', destructive: true });
    expect(engine.reasons(plan)).toEqual([{ code: 'flush', label: 'every key' }]);
    expect(engine.change(plan)).toEqual({ text: 'FLUSHDB', command: 'FLUSHDB', commands: 1 });
  });

  it("logs the run with its engine and the text's byte count only", async () => {
    await run('GET k1', 'op-logged');
    const logged = app.sqlite
      .query('SELECT provider_id, provider_request FROM operation_logs WHERE operation_id = ?')
      .get('op-logged') as { provider_id: string; provider_request: string };
    expect(logged.provider_id).toBe(KV_TEST);
    // No redaction is registered for the test engine, so the stored text is its byte count.
    expect(JSON.parse(logged.provider_request)).toEqual({
      version: 1,
      providerId: KV_TEST,
      kind: 'command',
      database: '0',
      text: '<6 bytes>'
    });
  });

  it("is never served to MCP's result reads: it has no registry row", async () => {
    await run('GET k1', 'op-unserved');
    expect(await app.runtime.operationResults.read('op-unserved')).toMatchObject({
      kind: 'unknown'
    });
  });
});

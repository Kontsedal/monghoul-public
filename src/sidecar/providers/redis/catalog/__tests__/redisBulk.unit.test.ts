import { describe, expect, it } from 'bun:test';
import { bulkSummaryText, RD_BULK, type RedisBulkSummary } from '@shared/providers/redis/redisBulk';
import { countPatternKeys, runBulkAction } from '@sidecar/providers/redis/catalog/redisBulk';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import type { RedisArgument, RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { bulkRefusal } from '@sidecar/query/redisTabs/redisBulkRouter';
import { rejection } from '@tests/helpers/rejection';

/**
 * The run of a key browser bulk action and the count of a pattern over a fake connection: one
 * command a key, the per-key outcomes, the batches, Stop between batches, the bounds and a lost
 * connection's words.
 */

const enc = (text: string) => new TextEncoder().encode(text);
const dec = (arg: RedisArgument) => (typeof arg === 'string' ? arg : new TextDecoder().decode(arg));
const b64 = (text: string) => Buffer.from(text).toString('base64');
const int = (n: number): RedisReply => ({ kind: 'integer', text: String(n) });
const err = (text: string): RedisReply => ({ kind: 'error', bytes: enc(text) });
const scanReply = (cursor: string, keys: string[]): RedisReply => ({
  kind: 'array',
  items: [
    { kind: 'bulk', bytes: enc(cursor) },
    { kind: 'array', items: keys.map((key) => ({ kind: 'bulk', bytes: enc(key) })) }
  ]
});

/** A fake server of string keys: UNLINK, EXPIRE and SCAN over pages, with per-key refusals. */
function fakeServer(options: {
  keys: string[];
  pages?: string[][];
  refuse?: Record<string, string>;
  onSend?: (commands: string[][]) => void;
}) {
  const live = new Set(options.keys);
  const sent: string[][] = [];
  const pages = options.pages ?? [options.keys];
  const send = async (commands: RedisArgument[][]): Promise<RedisReply[]> => {
    const texts = commands.map((command) => command.map(dec));
    sent.push(...texts);
    options.onSend?.(texts);
    return texts.map((command) => {
      const [name, key = ''] = command;
      if (name === 'SCAN') {
        const at = Number(command[1]);
        const next = at + 1 >= pages.length ? '0' : String(at + 1);
        return scanReply(next, pages[at] ?? []);
      }
      const refused = options.refuse?.[key];
      if (refused) return err(refused);
      if (!live.has(key)) return int(0);
      if (name === 'UNLINK') live.delete(key);
      return int(1);
    });
  };
  return { send, sent, live };
}

const stopNever = () => new AbortController().signal;

describe('runBulkAction of a selection', () => {
  it('sends UNLINK of each key and counts done, gone and refused keys by place', async () => {
    const server = fakeServer({ keys: ['a', 'b', 'd'], refuse: { d: 'NOPERM no' } });
    const summary = await runBulkAction(server.send, {
      action: { kind: 'delete', keys: ['a', 'b', 'c', 'd'].map(b64) },
      signal: stopNever()
    });
    expect(server.sent).toEqual([
      ['UNLINK', 'a'],
      ['UNLINK', 'b'],
      ['UNLINK', 'c'],
      ['UNLINK', 'd']
    ]);
    expect(summary).toMatchObject({ done: 2, gone: 1, failed: 1, reached: 4, ended: 'complete' });
    expect(summary.failedKeys).toEqual([{ at: 3, prefix: 'NOPERM' }]);
    expect([...server.live]).toEqual(['d']);
  });

  it('sends EXPIRE with the seconds, in batches of the bound', async () => {
    const keys = Array.from({ length: RD_BULK.batch + 3 }, (_, i) => `k${i}`);
    const batches: number[] = [];
    const server = fakeServer({ keys, onSend: (commands) => batches.push(commands.length) });
    const summary = await runBulkAction(server.send, {
      action: { kind: 'expire', keys: keys.map(b64), seconds: '60' },
      signal: stopNever()
    });
    expect(batches).toEqual([RD_BULK.batch, 3]);
    expect(server.sent[0]).toEqual(['EXPIRE', 'k0', '60']);
    expect(summary).toMatchObject({ done: keys.length, reached: keys.length, ended: 'complete' });
  });

  it('ends between two batches on a Stop, with the keys before it counted', async () => {
    const keys = Array.from({ length: RD_BULK.batch * 2 }, (_, i) => `k${i}`);
    const stop = new AbortController();
    const server = fakeServer({ keys, onSend: () => stop.abort() });
    const summary = await runBulkAction(server.send, {
      action: { kind: 'delete', keys: keys.map(b64) },
      signal: stop.signal
    });
    expect(summary).toMatchObject({
      done: RD_BULK.batch,
      reached: RD_BULK.batch,
      ended: 'stopped'
    });
  });

  it('ends denied after the bound of refusals with nothing written', async () => {
    const keys = Array.from({ length: RD_BULK.batch * 2 }, (_, i) => `k${i}`);
    const refuse = Object.fromEntries(keys.map((key) => [key, 'NOPERM no']));
    const server = fakeServer({ keys, refuse });
    const summary = await runBulkAction(server.send, {
      action: { kind: 'delete', keys: keys.map(b64) },
      signal: stopNever()
    });
    expect(summary.ended).toBe('denied');
    expect(server.sent).toHaveLength(RD_BULK.batch);
    expect(summary.failedKeys).toHaveLength(RD_BULK.batch);
  });

  it('ends with the server words after an error that stops writes', async () => {
    const server = fakeServer({ keys: ['a'], refuse: { a: 'READONLY replica' } });
    const error = await rejection(
      runBulkAction(server.send, {
        action: { kind: 'delete', keys: [b64('a')] },
        signal: stopNever()
      })
    );
    expect((error as Error).message).toContain('READONLY replica');
  });

  it('counts every reply of the batch before a stop-class error ends the run', async () => {
    const keys = ['a', 'b', 'c', 'd'];
    const server = fakeServer({ keys, refuse: { c: 'READONLY replica', d: 'READONLY replica' } });
    let last: RedisBulkSummary | null = null;
    const error = await rejection(
      runBulkAction(server.send, {
        action: { kind: 'delete', keys: keys.map(b64) },
        signal: stopNever(),
        onProgress: (now) => {
          last = { ...now, failedKeys: [...now.failedKeys] };
        }
      })
    );
    expect((error as Error).message).toBe(
      'The server stopped taking writes after 2 keys: READONLY replica'
    );
    // The whole batch ran on the server, so all four replies are in the summary.
    expect(last).toMatchObject({ done: 2, failed: 2, reached: 4 });
    expect((last as RedisBulkSummary | null)?.failedKeys).toEqual([
      { at: 2, prefix: 'READONLY' },
      { at: 3, prefix: 'READONLY' }
    ]);
  });

  it('runs beforeBatch before each batch, and its error ends the run before that batch', async () => {
    const keys = Array.from({ length: RD_BULK.batch + 1 }, (_, i) => `k${i}`);
    const server = fakeServer({ keys });
    let checks = 0;
    const error = await rejection(
      runBulkAction(server.send, {
        action: { kind: 'delete', keys: keys.map(b64) },
        signal: stopNever(),
        beforeBatch: async () => {
          checks++;
          if (checks === 2) throw new Error('The profile changed.');
        }
      })
    );
    expect((error as Error).message).toBe('The profile changed.');
    // The second batch was never sent.
    expect(server.sent).toHaveLength(RD_BULK.batch);
    expect(server.live.size).toBe(1);
  });

  it('says what may have run when the connection is lost', async () => {
    let calls = 0;
    const server = fakeServer({ keys: Array.from({ length: 600 }, (_, i) => `k${i}`) });
    const send = (commands: RedisArgument[][]) => {
      calls++;
      if (calls === 2) return Promise.reject(new RedisConnectionError('closed', 'closed'));
      return server.send(commands);
    };
    const error = await rejection(
      runBulkAction(send, {
        action: { kind: 'delete', keys: Array.from({ length: 600 }, (_, i) => b64(`k${i}`)) },
        signal: stopNever()
      })
    );
    expect(error).toBeInstanceOf(RedisConnectionError);
    expect((error as Error).message).toBe(
      'The connection was lost after 500 keys. The keys of the last batch, up to 100, may be deleted. Nothing is sent again.'
    );
  });

  it('gives the lost connection to onLost before it throws, so a Stop cannot hide it', async () => {
    const send = () => Promise.reject(new RedisConnectionError('closed', 'closed'));
    let lost: RedisConnectionError | null = null;
    await rejection(
      runBulkAction(send, {
        action: { kind: 'delete', keys: [b64('a')] },
        signal: stopNever(),
        onLost: (error) => {
          lost = error;
        }
      })
    );
    expect((lost as RedisConnectionError | null)?.message).toBe(
      'The connection was lost after 0 keys. The keys of the last batch, up to 1, may be deleted. Nothing is sent again.'
    );
  });
});

describe('runBulkAction of a pattern', () => {
  it('scans with MATCH and TYPE, deletes each new key once, and ends at cursor 0', async () => {
    const server = fakeServer({
      keys: ['u:1', 'u:2', 'u:3'],
      pages: [
        ['u:1', 'u:2'],
        ['u:2', 'u:3']
      ]
    });
    const summary = await runBulkAction(server.send, {
      action: { kind: 'pattern', pattern: 'u:*', type: 'string' },
      signal: stopNever()
    });
    expect(server.sent).toEqual([
      ['SCAN', '0', 'MATCH', 'u:*', 'COUNT', String(RD_BULK.scanCount), 'TYPE', 'string'],
      ['UNLINK', 'u:1'],
      ['UNLINK', 'u:2'],
      ['SCAN', '1', 'MATCH', 'u:*', 'COUNT', String(RD_BULK.scanCount), 'TYPE', 'string'],
      ['UNLINK', 'u:3']
    ]);
    expect(summary).toMatchObject({ done: 3, gone: 0, ended: 'complete' });
  });

  it('sends no MATCH for * and ends at its time bound', async () => {
    let clock = 0;
    const server = fakeServer({ keys: ['a', 'b'], pages: [['a'], ['b'], []] });
    const summary = await runBulkAction(server.send, {
      action: { kind: 'pattern', pattern: '*' },
      signal: stopNever(),
      now: () => {
        clock += RD_BULK.run.ms;
        return clock;
      }
    });
    expect(server.sent[0]).toEqual(['SCAN', '0', 'COUNT', String(RD_BULK.scanCount)]);
    expect(summary.ended).toBe('time');
  });
});

describe('countPatternKeys', () => {
  it('a pattern of several * on a server not known to have the fix is matched here', async () => {
    // The fake answers HELLO with an integer: no server name, so MATCH is not sent.
    const server = fakeServer({ keys: [], pages: [['app:cart:1', 'app:user:1', 'web:cart:2']] });
    const count = await countPatternKeys(server.send, { pattern: '*:cart:*' });
    expect(count).toMatchObject({ keys: 2, counted: 'all' });
    expect(server.sent[0]).toEqual(['HELLO']);
    expect(server.sent[1]).not.toContain('MATCH');
    // The run deletes only the keys that match.
    const run = fakeServer({
      keys: ['app:cart:1', 'app:user:1'],
      pages: [['app:cart:1', 'app:user:1']]
    });
    await runBulkAction(run.send, {
      action: { kind: 'pattern', pattern: '*:cart:*' },
      signal: stopNever()
    });
    expect([...run.live]).toEqual(['app:user:1']);
  });

  it('counts each key once and keeps the first keys', async () => {
    const pages = [
      ['a', 'b'],
      ['b', 'c', 'd', 'e', 'f', 'g']
    ];
    const server = fakeServer({ keys: [], pages });
    const count = await countPatternKeys(server.send, { pattern: 'x*' });
    expect(count).toEqual({
      keys: 7,
      counted: 'all',
      sample: ['a', 'b', 'c', 'd', 'e'].map(b64)
    });
    expect(server.sent.every((command) => command[0] === 'SCAN')).toBe(true);
  });

  it('says the count stopped at its time bound', async () => {
    let clock = 0;
    const server = fakeServer({ keys: [], pages: [['a'], ['b']] });
    const count = await countPatternKeys(server.send, {
      pattern: '*',
      now: () => {
        clock += RD_BULK.count.ms;
        return clock;
      }
    });
    expect(count).toMatchObject({ keys: 1, counted: 'time' });
  });
});

describe('bulkRefusal', () => {
  it('refuses a key twice, a TTL out of range, a long pattern and a bad type', () => {
    expect(bulkRefusal({ kind: 'delete', keys: [b64('a'), b64('a')] })).toBe(
      'The selection holds a key twice.'
    );
    expect(bulkRefusal({ kind: 'expire', keys: [b64('a')], seconds: '0' })).toContain('TTL');
    expect(bulkRefusal({ kind: 'pattern', pattern: 'x'.repeat(4097) })).toContain('4 KiB');
    expect(bulkRefusal({ kind: 'pattern', pattern: '*', type: 'a b' })).toContain('type');
    expect(bulkRefusal({ kind: 'delete', keys: [b64('a')] })).toBeNull();
  });

  it('takes every key a tab can load, and words a larger selection', () => {
    // The tab keeps the Scan action that crossed 50,000 keys whole, so 50,002 keys must fit.
    const loaded = Array.from({ length: 50_002 }, (_, i) => b64(`k${i}`));
    expect(bulkRefusal({ kind: 'delete', keys: loaded })).toBeNull();
    const many = Array.from({ length: RD_BULK.selectedKeys + 1 }, (_, i) => b64(`k${i}`));
    expect(bulkRefusal({ kind: 'delete', keys: many })).toContain('or fewer');
  });
});

describe('bulkSummaryText', () => {
  const summary = (over: Partial<RedisBulkSummary>): RedisBulkSummary => ({
    kind: 'delete',
    done: 0,
    gone: 0,
    failed: 0,
    reached: 0,
    ended: 'complete',
    failedKeys: [],
    ...over
  });
  it('says what was written, gone and refused', () => {
    expect(
      bulkSummaryText(
        summary({ done: 3, gone: 1, failed: 2, failedKeys: [{ at: 4, prefix: 'NOPERM' }] })
      )
    ).toBe('Deleted 3 keys. 1 key was already gone. 2 keys were not deleted (NOPERM).');
  });
  it('says where a Stop ended', () => {
    expect(bulkSummaryText(summary({ done: 5, reached: 5, ended: 'stopped' }), 9)).toBe(
      'Stopped after 5 of 9 keys. Deleted 5 keys.'
    );
  });
  it('says a pattern stopped at its limit', () => {
    expect(bulkSummaryText(summary({ kind: 'pattern', done: 1, ended: 'keys' }))).toBe(
      'Deleted 1 key. The run stopped at its limit. Run it again to delete the rest.'
    );
  });
});

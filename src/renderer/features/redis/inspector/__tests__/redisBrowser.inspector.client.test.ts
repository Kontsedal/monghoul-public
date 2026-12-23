import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createRedisKeyActions,
  keyMenuRows
} from '@renderer/features/redis/browser/redisBrowser.menu';
import {
  createRedisInspector,
  footerOf,
  footerText,
  inspectorRows,
  type RedisInspectorPageRequest,
  type RedisValueFooterInfo
} from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { bandRows } from '@renderer/features/redis/inspector/redisInspector.band';
import { keyNamePasteText } from '@renderer/features/redis/keyActions/redisKeyClipboard';
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import { redisPinId } from '@shared/providers/redis/redisNavigation';
import type { SqlCell } from '@shared/providers/tabular';
import { describe, expect, it, vi } from 'vitest';

/**
 * The key browser's inspector and a key's actions: the facts in words, the read through
 * `redisInspector.read` with Load more by the type's cursor and `expect`, one read in flight and
 * the count of reads, Stop, a late answer dropped; Copy Name, Copy Name as Base64, Pin and Unpin.
 * Each answer's note is in `redisInspector.band.client.test.ts`.
 */

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const HASH: RedisKeyFact = {
  key: 'a',
  state: 'ok',
  type: 'hash',
  pttl: '-1',
  encoding: 'hashtable',
  size: { command: 'HLEN', count: '3' },
  memory: '200'
};

/** An `ok` hash page of `rows`, with `next`. */
function hashPage(rows: SqlCell[][], next: string | null, fact = HASH): RedisInspectorRead {
  return {
    state: 'ok',
    fact,
    value: {
      shape: 'table',
      table: {
        kind: 'tabular',
        columns: ['field', 'value'].map((name, ordinal) => ({
          id: `c${ordinal}`,
          ordinal,
          name,
          typeName: 'bulk',
          format: 'redis-text',
          category: 'text' as const
        })),
        rows,
        completeness: {
          rowsComplete: true,
          valuesComplete: true,
          reason: 'complete',
          continuation: null,
          rerunRequired: false
        }
      },
      extra: { fieldTtls: 'unavailable' }
    },
    page: { cursor: '0', next, unit: 'fields', kept: rows.length, cut: null },
    observedAt: 1
  };
}

/** An inspector whose reads wait for the test to answer them. */
function setup(holdMs?: number) {
  const calls: { request: RedisInspectorPageRequest; signal: AbortSignal }[] = [];
  const answers: ((read: RedisInspectorRead) => void)[] = [];
  const fails: ((error: Error) => void)[] = [];
  const onFact = vi.fn();
  const def = defineController((ctx) =>
    createRedisInspector(ctx, {
      read: (request, signal) => {
        calls.push({ request, signal });
        return new Promise<RedisInspectorRead>((resolve, reject) => {
          answers.push(resolve);
          fails.push(reject);
        });
      },
      onFact,
      now: () => 5,
      ...(holdMs === undefined ? {} : { holdMs })
    })
  );
  const c = createTestController(def, { deps: {} as never, props: undefined as never });
  return { c, calls, answers, fails, onFact };
}

describe('the inspector rows', () => {
  it('words a sized read, and each state', () => {
    const fact: RedisKeyFact = {
      key: 'a',
      state: 'ok',
      type: 'hash',
      pttl: '60000',
      encoding: 'listpack',
      size: { command: 'HLEN', count: '42' },
      memory: '123456'
    };
    expect(inspectorRows(fact, 5_000)).toEqual([
      { label: 'Type', value: 'hash', title: 'hash' },
      // The TTL row carries its read, which the view counts down from.
      { label: 'TTL', value: 'Expires in 1m 0s', ttl: { pttl: '60000', readAt: 5_000 } },
      { label: 'Encoding', value: 'listpack' },
      { label: 'Size', value: '42 fields', title: 'HLEN 42' },
      // A unit, and the exact estimate in the title.
      {
        label: 'Memory',
        value: '120.6 KiB in memory',
        title: 'MEMORY USAGE 123,456 bytes. Estimated by Redis from 5 samples.'
      }
    ]);
    // A JSON key says JSON; a size command with no noun keeps the command.
    expect(
      inspectorRows(
        { key: 'a', state: 'ok', type: 'ReJSON-RL', size: { command: 'JSON.OBJLEN', count: '1' } },
        0
      )
    ).toEqual([
      { label: 'Type', value: 'JSON', title: 'ReJSON-RL' },
      // An `ok` fact with no PTTL says Unknown.
      { label: 'TTL', value: 'Unknown', ttl: { pttl: undefined, readAt: 0 } },
      { label: 'Size', value: 'JSON.OBJLEN 1', title: 'JSON.OBJLEN 1' }
    ]);
    expect(inspectorRows({ key: 'a', state: 'ok', type: 'set', pttl: '-1' }, 0)[1]).toMatchObject({
      value: 'No TTL'
    });
    expect(
      inspectorRows(
        { key: 'a', state: 'ok', type: 'list', size: { command: 'LLEN', count: '1' } },
        0
      )[2]
    ).toMatchObject({ value: '1 item' });
  });

  it('says how much of the value is loaded', () => {
    const base = { base64: 'a', phase: 'done' as const, goTo: false, answer: 'ok' as const };
    const page = (next: string | null, rows: number) => {
      const read = hashPage(
        Array.from({ length: rows }, (_, i) => [`f${i}`, 'v']),
        next,
        { ...HASH, size: { command: 'HLEN', count: '100000' } }
      ) as Extract<RedisInspectorRead, { state: 'ok' }>;
      return { ...base, fact: read.fact, value: read.value, page: read.page };
    };
    const first = footerOf(page('17', 1000));
    expect(first).toEqual({
      loaded: 1000,
      total: 100_000,
      unit: 'fields',
      noun: 'fields',
      partial: true,
      capNote: null
    });
    expect(footerText(first as RedisValueFooterInfo)).toBe('Loaded 1,000 of 100,000 fields');
    // At the row cap Load more is off, and the footer says where the rest is.
    expect(footerOf(page('17', 50_000))?.capNote).toBe(
      'The inspector stops here: read the rest with redis-cli.'
    );
    // A value read whole counts what it holds.
    const whole = hashPage([['f', 'v']], null) as Extract<RedisInspectorRead, { state: 'ok' }>;
    expect(
      footerOf({
        ...base,
        fact: { ...HASH, size: { command: 'HLEN', count: '1' } },
        value: whole.value,
        page: whole.page
      })
    ).toMatchObject({ loaded: 1, total: 1, noun: 'field', partial: false });
    expect(footerOf({ ...base, answer: 'gone' })).toBeNull();
    // A last page that holds fewer rows than the size is the whole value: a scan's count is a
    // guess. A key that moved while paging counts against the size.
    const short = {
      ...base,
      fact: { ...HASH, size: { command: 'HLEN', count: '3' } },
      value: whole.value,
      page: whole.page
    };
    expect(footerOf(short)).toMatchObject({ total: 1, partial: false });
    expect(footerOf({ ...short, changedWhilePaging: true })).toMatchObject({
      total: 3,
      noun: 'fields',
      partial: true
    });
    // With no size the count stands alone; a string counts its bytes.
    expect(
      footerText({
        loaded: 2,
        total: null,
        unit: 'items',
        noun: 'items',
        partial: true,
        capNote: null
      })
    ).toBe('Loaded 2 items');
    const bytes = { unit: 'bytes', noun: 'bytes', partial: true, capNote: null } as const;
    expect(footerText({ ...bytes, loaded: 1024 * 1024, total: 3_000_000 })).toBe(
      'Loaded 1.0 MiB of 2.9 MiB'
    );
    expect(footerText({ ...bytes, loaded: 2048, total: 2048, partial: false })).toBe(
      'Loaded 2.0 KiB of 2.0 KiB'
    );
    // 1 MiB of 1.05 MiB rounds to one text: the bytes then show exactly.
    expect(footerText({ ...bytes, loaded: 1024 * 1024, total: 1_100_000 })).toBe(
      'Loaded 1,048,576 of 1,100,000 bytes'
    );
  });
});

describe('the string view', () => {
  /** A string page of `bytes`, with `next`. */
  const stringPage = (bytes: Uint8Array, next: string | null): RedisInspectorRead => ({
    state: 'ok',
    fact: { key: 'a', state: 'ok', type: 'string', size: { command: 'STRLEN', count: '9' } },
    value: {
      shape: 'reply',
      reply: {
        kind: 'bulk',
        bytes: { base64: Buffer.from(bytes).toString('base64'), size: bytes.length }
      }
    },
    page: { cursor: '0', next, unit: 'bytes', kept: bytes.length, cut: null },
    observedAt: 1
  });

  it('joins the pages, holds back a split character, and opens a binary value on Hex', async () => {
    const { c, answers } = setup();
    const euro = new TextEncoder().encode('ab€');
    c.api.inspect('a');
    answers[0]?.(stringPage(euro.subarray(0, 3), '3'));
    await settle();
    // The cut euro sign is held back while a next page is there: the value is text.
    expect(c.api.stringValue.peek()?.rows.map((row) => row.map((t) => t.text).join(''))).toEqual([
      'ab'
    ]);
    expect(c.api.valueTab.peek()).toBe('text');
    c.api.loadMore();
    answers[1]?.(stringPage(euro.subarray(3), null));
    await settle();
    expect(c.api.stringValue.peek()?.bytes).toEqual(euro);
    expect(c.api.stringValue.peek()?.binary).toBe(false);
    // A binary key opens on Hex; a chosen tab stays for the key and resets for another.
    c.api.inspect('b');
    answers[2]?.(stringPage(Uint8Array.from([0xff, 0x41]), null));
    await settle();
    expect(c.api.valueTab.peek()).toBe('hex');
    c.api.setValueTab('text');
    c.api.refresh();
    answers[3]?.(stringPage(Uint8Array.from([0xff, 0x41]), null));
    await settle();
    expect(c.api.valueTab.peek()).toBe('text');
    c.api.inspect('c');
    answers[4]?.(stringPage(Uint8Array.from([0xff]), null));
    await settle();
    expect(c.api.valueTab.peek()).toBe('hex');
    c.api.clear();
    expect(c.api.stringValue.peek()).toBeNull();
    c.dispose();
  });

  it('builds the view once a page, cuts the Text tab at 2 MiB, and keeps the first tab', async () => {
    const { c, answers } = setup();
    c.api.inspect('a');
    answers[0]?.(stringPage(new TextEncoder().encode('plain'), '5'));
    await settle();
    const view = c.api.stringValue.peek();
    expect(view?.textCut).toBe(false);
    expect(c.api.valueTab.peek()).toBe('text');
    // Load more changes the phase only: the view is the same object.
    c.api.loadMore();
    expect(c.api.state.peek()?.phase).toBe('more');
    expect(c.api.stringValue.peek()).toBe(view);
    // A binary next page keeps the tab of the first page.
    answers[1]?.(stringPage(Uint8Array.from([0xff, 0x00]), null));
    await settle();
    expect(c.api.stringValue.peek()?.binary).toBe(true);
    expect(c.api.valueTab.peek()).toBe('text');
    // Past 2 MiB the Text tab holds the first 2 MiB, the Hex tab every byte.
    const big = new Uint8Array(2 * 1024 * 1024 + 10).fill(0x61);
    c.api.inspect('b');
    answers[2]?.(stringPage(big, null));
    await settle();
    const cut = c.api.stringValue.peek();
    expect(cut?.textCut).toBe(true);
    expect(cut?.bytes.length).toBe(big.length);
    expect(cut?.rows.flat().reduce((n, token) => n + token.text.length, 0)).toBe(2 * 1024 * 1024);
    c.dispose();
  });
});

describe('JSON, stream and the default tab', () => {
  const okOf = (type: string, value: Extract<RedisInspectorRead, { state: 'ok' }>['value']) =>
    ({
      state: 'ok',
      fact: { key: 'a', state: 'ok', type },
      value,
      page: { cursor: '0', next: null, unit: 'bytes', kept: 0, cut: null },
      observedAt: 1
    }) as RedisInspectorRead;
  const bulk = (text: string, size = text.length) => ({
    kind: 'bulk' as const,
    bytes: { base64: btoa(text), size }
  });

  it('a JSON key shows its tree first, a path read sends the path, and Back reads the key', async () => {
    const { c, calls, answers } = setup();
    c.api.inspect('a');
    answers[0]?.(okOf('ReJSON-RL', { shape: 'reply', reply: bulk('{"n":12345678901234567890}') }));
    await settle();
    expect(c.api.jsonView.peek()?.document).toEqual({ n: { $numberLong: '12345678901234567890' } });
    expect(c.api.jsonView.peek()?.rows.map((row) => row.map((t) => t.text).join(''))).toEqual([
      '{',
      '  "n": 12345678901234567890',
      '}'
    ]);
    expect(c.api.valueTab.peek()).toBe('tree');
    c.api.readPath('$.n');
    expect(calls[1]?.request).toEqual({ key: 'a', cursor: '0', path: '$.n' });
    answers[1]?.(okOf('ReJSON-RL', { shape: 'reply', reply: bulk('[1]') }));
    await settle();
    expect(c.api.state.peek()?.path).toBe('$.n');
    c.api.readPath(null);
    expect(calls[2]?.request).toEqual({ key: 'a', cursor: '0' });
    c.dispose();
  });

  it('a cut JSON text has no tree and opens on Raw; a string with JSON gets the JSON view', async () => {
    const { c, answers } = setup();
    c.api.inspect('a');
    answers[0]?.(okOf('ReJSON-RL', { shape: 'reply', reply: bulk('{"n":1', 9) }));
    await settle();
    expect(c.api.jsonView.peek()).toMatchObject({ document: null, cut: true });
    expect(c.api.valueTab.peek()).toBe('raw');
    c.api.inspect('b');
    answers[1]?.(okOf('string', { shape: 'reply', reply: bulk('[1,2]') }));
    await settle();
    expect(c.api.jsonView.peek()?.document).toEqual([1, 2]);
    expect(c.api.valueTab.peek()).toBe('text');
    c.api.inspect('c');
    answers[2]?.(okOf('string', { shape: 'reply', reply: bulk('plain') }));
    await settle();
    expect(c.api.jsonView.peek()).toBeNull();
    c.dispose();
  });

  it('a string over 2 MiB has no JSON tab; a JSON string draws a tree and builds no rows', async () => {
    const { c, answers } = setup();
    const big = `[${'1,'.repeat(1_100_000)}1]`;
    c.api.inspect('a');
    answers[0]?.(okOf('string', { shape: 'reply', reply: bulk(big) }));
    await settle();
    expect(c.api.stringValue.peek()?.bytes.length).toBe(big.length);
    expect(c.api.jsonView.peek()).toBeNull();
    c.api.inspect('b');
    answers[1]?.(okOf('string', { shape: 'reply', reply: bulk('[1,2]') }));
    await settle();
    expect(c.api.jsonView.peek()).toEqual({ document: [1, 2], rows: [], cut: false });
    c.dispose();
  });

  it('a Refresh that finds a new type drops the chosen tab; the same type keeps it', async () => {
    const { c, answers } = setup();
    c.api.inspect('a');
    answers[0]?.(okOf('stream', { shape: 'none', infoCommand: null }));
    await settle();
    c.api.setValueTab('groups');
    c.api.refresh();
    answers[1]?.(okOf('string', { shape: 'reply', reply: bulk('x') }));
    await settle();
    expect(c.api.valueTab.peek()).toBe('text');
    c.api.setValueTab('hex');
    c.api.refresh();
    answers[2]?.(okOf('string', { shape: 'reply', reply: bulk('y') }));
    await settle();
    expect(c.api.valueTab.peek()).toBe('hex');
    c.dispose();
  });

  it('a stream opens on Entries', async () => {
    const { c, answers } = setup();
    c.api.inspect('a');
    answers[0]?.(okOf('stream', { shape: 'none', infoCommand: null }));
    await settle();
    expect(c.api.valueTab.peek()).toBe('entries');
    c.dispose();
  });
});

describe('createRedisInspector', () => {
  it('reads the selected key from cursor 0, gives the list its fact, and drops a left key', async () => {
    const { c, calls, answers, onFact } = setup();
    c.api.inspect('a');
    c.api.inspect('b', { goTo: true });
    expect(c.api.state.peek()).toEqual({ base64: 'b', phase: 'reading', goTo: true });
    // The second read aborted the first.
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(calls[1]?.request).toEqual({ key: 'b', cursor: '0' });
    answers[0]?.(hashPage([['x', '1']], null));
    answers[1]?.({ state: 'gone', fact: { key: 'b', state: 'gone' }, observedAt: 1 });
    await settle();
    expect(c.api.state.peek()).toEqual({
      base64: 'b',
      phase: 'done',
      goTo: true,
      fact: { key: 'b', state: 'gone' },
      readAt: 5,
      answer: 'gone'
    });
    expect(onFact.mock.calls).toEqual([[{ key: 'b', state: 'gone' }]]);
    c.api.refresh();
    expect(c.api.state.peek()?.phase).toBe('reading');
    // A clear drops the answer of the read in flight.
    c.api.clear();
    answers[2]?.(hashPage([['x', '1']], null));
    await settle();
    expect(c.api.state.peek()).toBeNull();
    expect(onFact).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('Load more sends the next cursor and the first type, and joins the rows once each', async () => {
    const { c, calls, answers } = setup();
    c.api.inspect('a');
    answers[0]?.(
      hashPage(
        [
          ['f1', '1'],
          ['f2', '2']
        ],
        '17'
      )
    );
    await settle();
    expect(c.api.canLoadMore.peek()).toBe(true);
    c.api.loadMore();
    expect(c.api.state.peek()?.phase).toBe('more');
    expect(calls[1]?.request).toEqual({ key: 'a', cursor: '17', expect: 'hash' });
    // HSCAN gives f2 again in a later batch: it shows once.
    answers[1]?.(
      hashPage(
        [
          ['f2', '2'],
          ['f3', '3']
        ],
        null
      )
    );
    await settle();
    const state = c.api.state.peek();
    expect(state?.value?.shape === 'table' && state.value.table.rows).toEqual([
      ['f1', '1'],
      ['f2', '2'],
      ['f3', '3']
    ]);
    expect(state?.page?.next).toBeNull();
    expect(c.api.canLoadMore.peek()).toBe(false);
    expect(state?.changedWhilePaging).toBeUndefined();
    c.dispose();
  });

  it('counts each read as it starts, before its answer: a read, a Refresh, a Load more', async () => {
    const { c, answers } = setup();
    expect(c.api.readCount.peek()).toBe(0);
    c.api.inspect('a');
    expect(c.api.readCount.peek()).toBe(1);
    answers[0]?.(hashPage([['f1', '1']], '9'));
    await settle();
    expect(c.api.readCount.peek()).toBe(1);
    c.api.loadMore();
    expect(c.api.readCount.peek()).toBe(2);
    // The Load more counts apart too: it does not end an added part's line.
    expect(c.api.moreCount.peek()).toBe(1);
    answers[1]?.(hashPage([['f2', '2']], null));
    await settle();
    c.api.refresh();
    expect(c.api.readCount.peek()).toBe(3);
    expect(c.api.moreCount.peek()).toBe(1);
    // Stop and a clear start no read.
    c.api.stop();
    c.api.clear();
    expect(c.api.readCount.peek()).toBe(3);
    c.dispose();
  });

  it('says the key changed while paging when its size moved', async () => {
    const { c, answers } = setup();
    c.api.inspect('a');
    answers[0]?.(hashPage([['f1', '1']], '9'));
    await settle();
    c.api.loadMore();
    answers[1]?.(hashPage([['f2', '2']], null, { ...HASH, size: { command: 'HLEN', count: '4' } }));
    await settle();
    expect(c.api.state.peek()?.changedWhilePaging).toBe(true);
    c.dispose();
  });

  it('Stop aborts the read and keeps the value read so far', async () => {
    const { c, calls, answers } = setup();
    c.api.inspect('a');
    answers[0]?.(hashPage([['f1', '1']], '9'));
    await settle();
    c.api.loadMore();
    c.api.stop();
    expect(calls[1]?.signal.aborted).toBe(true);
    const state = c.api.state.peek();
    expect(state?.phase).toBe('done');
    expect(state?.stopped).toBe(true);
    expect(state?.value?.shape === 'table' && state.value.table.rows).toEqual([['f1', '1']]);
    // The late answer of the stopped read is dropped.
    answers[1]?.(hashPage([['f2', '2']], null));
    await settle();
    expect(c.api.state.peek()?.value?.shape === 'table' && c.api.state.peek()?.page?.next).toBe(
      '9'
    );
    // A first read stopped before its answer says so.
    c.api.inspect('b');
    c.api.stop();
    const note = bandRows({
      state: c.api.state.peek() as never,
      database: 0,
      keyOutcome: null,
      draftOutcome: null,
      readCount: 0
    }).note;
    expect(note?.text).toBe('Stopped before the key was read.');
    c.dispose();
  });

  it('a failed Load more keeps the value and the failure; each other answer sets its state', async () => {
    const { c, calls, answers, fails } = setup();
    c.api.inspect('a');
    answers[0]?.(hashPage([['f1', '1']], '9'));
    await settle();
    c.api.loadMore();
    fails[1]?.(new Error('The Redis connection closed.'));
    await settle();
    let state = c.api.state.peek();
    expect(state?.error).toBe('The Redis connection closed.');
    expect(state?.value?.shape).toBe('table');
    // A next page too large or refused keeps the value read so far, with words (rd12 N1).
    c.api.loadMore();
    answers[2]?.({ state: 'too-large', fact: HASH, observedAt: 1 });
    await settle();
    state = c.api.state.peek();
    expect(state).toMatchObject({
      answer: 'ok',
      phase: 'done',
      error: 'The next page is too large to read here.'
    });
    expect(state?.value?.shape === 'table' && state.value.table.rows).toEqual([['f1', '1']]);
    // The same Load more would get the same answer: it is off until Refresh.
    expect(c.api.canLoadMore.peek()).toBe(false);
    const sent = calls.length;
    c.api.loadMore();
    expect(calls.length).toBe(sent);
    c.api.refresh();
    answers[3]?.(hashPage([['f1', '1']], '9'));
    await settle();
    expect(c.api.canLoadMore.peek()).toBe(true);
    c.api.loadMore();
    answers[4]?.({ state: 'denied', fact: HASH, error: 'NOPERM x', observedAt: 1 });
    await settle();
    expect(c.api.state.peek()).toMatchObject({
      answer: 'ok',
      moreRefused: true,
      error: 'No permission to read the next page.'
    });
    c.api.refresh();
    // A tab chosen for the old type is dropped by a type change.
    c.api.setValueTab('groups');
    answers[5]?.({ state: 'changed', was: 'hash', fact: { ...HASH, type: 'zset' }, observedAt: 1 });
    await settle();
    state = c.api.state.peek();
    expect(state).toMatchObject({ answer: 'changed', was: 'hash', fact: { type: 'zset' } });
    expect(state?.value).toBeUndefined();
    expect(c.api.valueTab.peek()).not.toBe('groups');
    c.api.refresh();
    answers[6]?.({ state: 'denied', fact: HASH, error: 'NOPERM x', observedAt: 1 });
    await settle();
    expect(c.api.state.peek()).toMatchObject({ answer: 'denied', words: 'NOPERM x' });
    c.dispose();
  });
});

describe('another key holds the key on view (no empty pane between two keys)', () => {
  const KEY_A = btoa('a');
  const KEY_B = btoa('b');
  const KEY_C = btoa('c');
  /** An inspector with key `a` read and on view. */
  async function withKeyA(holdMs?: number) {
    const t = setup(holdMs);
    t.c.api.inspect(KEY_A);
    t.answers[0]?.(hashPage([['f', 'v']], null));
    await settle();
    expect(t.c.api.state.peek()).toMatchObject({ base64: KEY_A, phase: 'done', answer: 'ok' });
    return t;
  }

  it('a fast answer takes the place of the key before in one step, and its tab starts new', async () => {
    const t = await withKeyA();
    t.c.api.setValueTab('hex');
    const seen: string[] = [];
    const stop = t.c.api.state.subscribe((state) => seen.push(`${state?.base64}:${state?.phase}`));
    t.c.api.inspect(KEY_B);
    // The read is sent and counted at once; the key before stays whole, with its tab.
    expect(t.calls[1]?.request).toEqual({ key: KEY_B, cursor: '0' });
    expect(t.c.api.readCount.peek()).toBe(2);
    expect(t.c.api.state.peek()).toMatchObject({ base64: KEY_A, phase: 'done', answer: 'ok' });
    expect(t.c.api.valueTab.peek()).toBe('hex');
    t.answers[1]?.(hashPage([['g', 'w']], null, { ...HASH, key: 'b' }));
    await settle();
    expect(t.c.api.state.peek()).toMatchObject({ base64: KEY_B, phase: 'done', answer: 'ok' });
    expect(t.c.api.valueTab.peek()).not.toBe('hex');
    // No state of the new key as a read with no value was ever on view.
    expect(seen.filter((one) => one.endsWith(':reading'))).toEqual([]);
    stop();
    t.c.dispose();
  });

  it('a slow read shows as a read once the hold ends, and its answer still lands', async () => {
    const t = await withKeyA(20);
    t.c.api.inspect(KEY_B);
    expect(t.c.api.state.peek()?.base64).toBe(KEY_A);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(t.c.api.state.peek()).toEqual({ base64: KEY_B, phase: 'reading', goTo: false });
    t.answers[1]?.(hashPage([['g', 'w']], null, { ...HASH, key: 'b' }));
    await settle();
    expect(t.c.api.state.peek()).toMatchObject({ base64: KEY_B, phase: 'done', answer: 'ok' });
    t.c.dispose();
  });

  it('a run of keys keeps one hold from the first key left, and only the last answer lands', async () => {
    const t = await withKeyA(40);
    t.c.api.inspect(KEY_B);
    await new Promise((resolve) => setTimeout(resolve, 25));
    t.c.api.inspect(KEY_C, { goTo: true });
    expect(t.calls[1]?.signal.aborted).toBe(true);
    expect(t.c.api.state.peek()?.base64).toBe(KEY_A);
    // 25 ms more passes the hold of 40 ms that began at the first key.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(t.c.api.state.peek()).toEqual({ base64: KEY_C, phase: 'reading', goTo: true });
    t.answers[1]?.(hashPage([['late', 'x']], null, { ...HASH, key: 'b' }));
    t.answers[2]?.(hashPage([['h', 'y']], null, { ...HASH, key: 'c' }));
    await settle();
    expect(t.c.api.state.peek()).toMatchObject({ base64: KEY_C, phase: 'done', goTo: true });
    t.c.dispose();
  });

  it('back to the key on view inside the hold ends the other read and reads nothing', async () => {
    const t = await withKeyA();
    const before = t.c.api.state.peek();
    t.c.api.inspect(KEY_B);
    t.c.api.inspect(KEY_A);
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]?.signal.aborted).toBe(true);
    t.answers[1]?.(hashPage([['g', 'w']], null, { ...HASH, key: 'b' }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(t.c.api.state.peek()).toBe(before);
    t.c.dispose();
  });

  it('Stop, Refresh, Load more and a failure inside the hold act on the new key', async () => {
    const stopped = await withKeyA();
    stopped.c.api.inspect(KEY_B);
    stopped.c.api.stop();
    expect(stopped.c.api.state.peek()).toEqual({
      base64: KEY_B,
      phase: 'done',
      goTo: false,
      stopped: true
    });
    stopped.c.dispose();

    const refreshed = await withKeyA();
    refreshed.c.api.inspect(KEY_B);
    refreshed.c.api.refresh();
    expect(refreshed.c.api.state.peek()).toEqual({ base64: KEY_B, phase: 'reading', goTo: false });
    expect(refreshed.calls[2]?.request).toEqual({ key: KEY_B, cursor: '0' });
    refreshed.c.dispose();

    const more = await withKeyA();
    more.c.api.inspect(KEY_B);
    more.c.api.loadMore();
    expect(more.c.api.state.peek()).toEqual({ base64: KEY_B, phase: 'reading', goTo: false });
    expect(more.calls).toHaveLength(2);
    more.c.dispose();

    const failed = await withKeyA();
    failed.c.api.inspect(KEY_B);
    failed.fails[1]?.(new Error('socket closed'));
    await settle();
    expect(failed.c.api.state.peek()).toEqual({
      base64: KEY_B,
      goTo: false,
      phase: 'done',
      error: 'socket closed'
    });
    failed.c.dispose();
  });

  it('Close inside the hold leaves no key, and the late hold changes nothing', async () => {
    const t = await withKeyA(20);
    t.c.api.inspect(KEY_B);
    t.c.api.clear();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(t.c.api.state.peek()).toBeNull();
    t.c.dispose();
  });
});

describe('a key action', () => {
  const setup = () => {
    const locator = (base64: string) => ({
      version: 1 as const,
      providerId: 'redis' as const,
      kind: 'key' as const,
      database: 2,
      key: { base64 }
    });
    const pinned = redisPinId('rd1', locator(btoa('p')));
    const trpc = {
      providerCatalog: {
        listPins: {
          query: async () => [
            { id: pinned, connectionId: 'rd1', providerId: 'redis', locator: locator(btoa('p')) },
            {
              id: 'pp:other',
              connectionId: 'rd9',
              providerId: 'redis',
              locator: locator(btoa('q'))
            }
          ]
        },
        redisPin: { mutate: vi.fn(async () => ({ created: true })) },
        unpin: { mutate: vi.fn(async () => ({})) }
      }
    };
    const writeText = vi.fn(async () => {});
    const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
    const def = defineController((ctx) =>
      createRedisKeyActions(ctx, { connectionId: 'rd1', database: 2 })
    );
    const c = createTestController(def, {
      deps: { trpc, clipboard: { writeText }, toast } as never,
      props: undefined as never
    });
    return { c, trpc, writeText, toast, pinned, locator };
  };

  it('Copy Name keeps the raw name and its bytes for a paste; Copy Value Escaped and a binary name do not', async () => {
    const t = setup();
    // Copy Name of `a\x00`, the six raw characters: a paste of them names the same key.
    t.c.api.copyName(btoa('a\\x00'));
    await settle();
    expect(t.writeText).toHaveBeenLastCalledWith('a\\x00');
    expect(keyNamePasteText('a\\x00')).toBe('a\\\\x00');
    expect(keyNamePasteText('other')).toBeNull();
    // Copy Value Escaped writes the display form, which Go to key reads as typed.
    t.c.api.copyValueEscaped(new Uint8Array([0x61, 0x00]));
    await settle();
    expect(t.writeText).toHaveBeenLastCalledWith('a\\x00');
    expect(keyNamePasteText('a\\x00')).toBeNull();
    // A name that is not UTF-8 copies as base64, which is no key name to paste.
    t.c.api.copyName(btoa('a\\b'));
    await settle();
    t.c.api.copyName('/wA=');
    await settle();
    expect(keyNamePasteText('/wA=')).toBeNull();
    expect(keyNamePasteText('a\\b')).toBeNull();
    t.c.dispose();
  });

  it('pins a key of this profile and unpins a pinned one; another profile pin is not this one', async () => {
    const t = setup();
    await settle();
    expect(t.c.api.pinIds.peek()).toEqual(new Set([t.pinned]));
    expect(t.c.api.isPinned(btoa('p'))).toBe(true);
    expect(t.c.api.isPinned(btoa('q'))).toBe(false);
    t.c.api.togglePin(btoa('p'));
    expect(t.trpc.providerCatalog.unpin.mutate).toHaveBeenCalledWith({ pinId: t.pinned });
    t.c.api.togglePin(btoa('q'));
    expect(t.trpc.providerCatalog.redisPin.mutate).toHaveBeenCalledWith({
      connectionId: 'rd1',
      locator: t.locator(btoa('q'))
    });
    expect(keyMenuRows(true).map((row) => row.label)).toEqual([
      'Copy Name',
      'Copy Name as Base64',
      'Unpin'
    ]);
    expect(keyMenuRows(false).at(-1)?.label).toBe('Pin');
    t.c.dispose();
  });

  it('copies a value as its text, as base64, or escaped, with a toast for each', async () => {
    const t = setup();
    t.c.api.copyValue(new TextEncoder().encode('a\tb\nc'));
    t.c.api.copyValue(Uint8Array.from([0xff, 0x00]));
    t.c.api.copyValueBase64(new TextEncoder().encode('ab'));
    t.c.api.copyValueEscaped(Uint8Array.from([0x5c, 0xff]));
    await settle();
    expect(t.writeText.mock.calls).toEqual([['a\tb\nc'], ['/wA='], ['YWI='], ['\\\\\\xff']]);
    expect(t.toast.success.mock.calls.map((call) => call[0])).toEqual([
      'Copied to clipboard',
      'Copied as base64: the value is not UTF-8 text (2 bytes)',
      'Copied the value as base64',
      'Copied as escaped text'
    ]);
    // A copy of a value not whole says so; a total equal to the bytes is whole (rd12 S2).
    t.c.api.copyValue(new TextEncoder().encode('ab'), 4096);
    t.c.api.copyValueBase64(new TextEncoder().encode('ab'), 4096);
    t.c.api.copyValueEscaped(new TextEncoder().encode('ab'), 2);
    await settle();
    // A partial copy keeps its format words, and at the cap says where the rest is (rd13 S2).
    t.c.api.copyValue(Uint8Array.from([0xff, 0x00]), 4096);
    t.c.api.copyValueBase64(new Uint8Array(16 * 1024 * 1024), 20_000_000);
    await settle();
    expect(t.toast.success.mock.calls.slice(4).map((call) => call[0])).toEqual([
      'Copied the first 2 bytes of 4,096. Load more to copy the rest.',
      'Copied the first 2 bytes of 4,096 as base64. Load more to copy the rest.',
      'Copied as escaped text',
      'Copied the first 2 bytes of 4,096 as base64: the value is not UTF-8 text. Load more to copy the rest.',
      'Copied the first 16,777,216 bytes of 20,000,000 as base64. Read the rest with redis-cli.'
    ]);
    t.c.dispose();
  });

  it('copies the name as it is, the bytes as base64, and nothing for an empty key', async () => {
    const t = setup();
    t.c.api.copyName(btoa('user:1'));
    t.c.api.copyName('/wBh');
    t.c.api.copyBase64(btoa('user:1'));
    t.c.api.copyName('');
    await settle();
    expect(t.writeText.mock.calls).toEqual([['user:1'], ['/wBh'], [btoa('user:1')]]);
    expect(t.toast.success.mock.calls.map((call) => call[0])).toEqual([
      'Copied to clipboard',
      'Copied as base64: the key is not UTF-8 text',
      'Copied the key as base64'
    ]);
    expect(t.toast.info).toHaveBeenCalledWith('The key is empty.');
    // Copy Name as Base64 of the empty key copies nothing too.
    t.c.api.copyBase64('');
    await settle();
    expect(t.writeText).toHaveBeenCalledTimes(3);
    expect(t.toast.info).toHaveBeenCalledTimes(2);
    t.c.dispose();
  });
});

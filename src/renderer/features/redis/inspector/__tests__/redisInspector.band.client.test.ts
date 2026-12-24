import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { bandRows } from '@renderer/features/redis/inspector/redisInspector.band';
import type { RedisEditOutcome } from '@renderer/features/redis/inspector/redisInspector.edit';
import type { RedisKeyOutcome } from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import { describe, expect, it } from 'vitest';

/**
 * The words of the inspector's band (rd27 A2): each state's note with its tone, its button and the
 * server's words in its title; the outcome row of a key action or an Apply, the newer one, over
 * its own key, a success until a later read starts and an error until the user acts.
 */

const KEY = btoa('session:42');
const FACT: RedisKeyFact = { key: KEY, state: 'ok', type: 'hash', pttl: '-1' };
const done: RedisInspectorState = { base64: KEY, phase: 'done', goTo: false };

const noteOf = (state: Partial<RedisInspectorState>, database = 0) =>
  bandRows({
    state: { ...done, ...state },
    database,
    keyOutcome: null,
    draftOutcome: null,
    readCount: 0
  }).note;

const outcomeOf = (
  keyOutcome: RedisKeyOutcome | null,
  draftOutcome: RedisEditOutcome | null,
  readCount = 1,
  state: Partial<RedisInspectorState> = {}
) =>
  bandRows({
    state: { ...done, answer: 'ok', fact: FACT, ...state },
    database: 0,
    keyOutcome,
    draftOutcome,
    readCount
  }).outcome;

const keyLine = (more: Partial<RedisKeyOutcome> = {}): RedisKeyOutcome => ({
  tone: 'success',
  text: 'The TTL was set.',
  key: KEY,
  seq: 1,
  afterRead: 1,
  ...more
});
const draftLine = (more: Partial<RedisEditOutcome> = {}): RedisEditOutcome => ({
  tone: 'success',
  text: '1 change applied.',
  seq: 2,
  afterRead: 1,
  ...more
});

describe('the note', () => {
  it('a key read with nothing to say has no note', () => {
    expect(noteOf({ answer: 'ok', fact: FACT })).toBeNull();
  });

  it('each state says its words in its tone, with the button that acts on it', () => {
    expect(noteOf({ phase: 'reading' })).toEqual({
      id: 'reading',
      tone: 'plain',
      text: 'Reading the key…'
    });
    expect(noteOf({ stopped: true })).toEqual({
      id: 'stopped',
      tone: 'plain',
      text: 'Stopped before the key was read.',
      action: 'refresh'
    });
    expect(noteOf({ answer: 'gone' })).toEqual({
      id: 'gone',
      tone: 'warning',
      text: 'This key no longer exists.',
      action: 'close'
    });
    expect(noteOf({ answer: 'changed', was: 'string', fact: { ...FACT, type: 'zset' } })).toEqual({
      id: 'changed',
      tone: 'warning',
      text: 'This key is now a zset. It was a string.',
      action: 'refresh'
    });
    expect(noteOf({ answer: 'too-large', fact: FACT })).toEqual({
      id: 'too-large',
      tone: 'warning',
      text: 'The value is too large to show here. Read a part of it with redis-cli.'
    });
  });

  it('Go to key of a missing key names the database', () => {
    expect(noteOf({ answer: 'gone', goTo: true }, 3)?.text).toBe('No key with this name in db3.');
  });

  it("a refused read has no button, and the server's words are in the title", () => {
    expect(noteOf({ answer: 'denied', words: 'NOPERM this user has no permissions' })).toEqual({
      id: 'denied',
      tone: 'warning',
      text: 'No permission to read this key.',
      title: 'NOPERM this user has no permissions'
    });
    expect(noteOf({ answer: 'denied' })).not.toHaveProperty('title');
  });

  it('an error answer quotes Redis with one full stop; a thrown error gives its message (decision 4)', () => {
    expect(noteOf({ answer: 'error', words: 'ERR the value of this key does not parse' })).toEqual({
      id: 'error',
      tone: 'error',
      text: 'The read failed. Redis said: ERR the value of this key does not parse.',
      title: 'ERR the value of this key does not parse',
      action: 'refresh'
    });
    expect(noteOf({ answer: 'error', words: 'ERR odd.' })?.text).toBe(
      'The read failed. Redis said: ERR odd.'
    );
    expect(noteOf({ answer: 'error' })?.text).toBe('The read failed.');
    expect(noteOf({ error: 'Request timed out' })).toEqual({
      id: 'thrown',
      tone: 'error',
      text: 'The read failed. Request timed out',
      action: 'refresh'
    });
  });

  it('a failed Load more shows its words beside the value, with no button', () => {
    const value = { shape: 'none', infoCommand: null } as unknown as RedisInspectorState['value'];
    expect(
      noteOf({ answer: 'ok', fact: FACT, value, error: 'No permission to read the next page.' })
    ).toEqual({
      id: 'more-failed',
      tone: 'error',
      text: 'No permission to read the next page.'
    });
    // A key that also changed while it was paged offers Refresh.
    expect(
      noteOf({ answer: 'ok', fact: FACT, value, error: 'closed', changedWhilePaging: true })?.action
    ).toBe('refresh');
  });

  it('a key that changed while it was paged says so, with Refresh', () => {
    expect(noteOf({ answer: 'ok', fact: FACT, changedWhilePaging: true })).toEqual({
      id: 'paged',
      tone: 'warning',
      text: 'The key changed while you paged.',
      action: 'refresh'
    });
  });
});

describe('the outcome row', () => {
  it('shows a key action over the key it names only, with the keys to check', () => {
    expect(outcomeOf(keyLine({ tone: 'error', check: [KEY] }), null)).toEqual({
      id: 'key',
      tone: 'error',
      text: 'The TTL was set.',
      check: [KEY]
    });
    expect(outcomeOf(keyLine({ key: btoa('other') }), null)).toBeNull();
  });

  it('a success shows through its own read and goes when a later read starts', () => {
    expect(outcomeOf(keyLine(), null, 1)?.text).toBe('The TTL was set.');
    expect(outcomeOf(keyLine(), null, 2)).toBeNull();
    expect(outcomeOf(null, draftLine(), 1)?.text).toBe('1 change applied.');
    expect(outcomeOf(null, draftLine(), 2)).toBeNull();
  });

  it('an error and an unknown outcome stay through later reads', () => {
    expect(outcomeOf(keyLine({ tone: 'error' }), null, 9)?.tone).toBe('error');
    expect(outcomeOf(null, draftLine({ tone: 'error', text: 'Outcome unknown.' }), 9)?.text).toBe(
      'Outcome unknown.'
    );
  });

  it('one row: the newer outcome by seq wins', () => {
    expect(outcomeOf(keyLine({ seq: 1 }), draftLine({ seq: 2 }))?.id).toBe('draft');
    expect(outcomeOf(keyLine({ seq: 3 }), draftLine({ seq: 2 }))?.id).toBe('key');
    // A key action's line of another key does not count.
    expect(outcomeOf(keyLine({ seq: 3, key: btoa('other') }), draftLine({ seq: 2 }))?.id).toBe(
      'draft'
    );
  });

  it('an older Apply error does not come back when a newer success goes', () => {
    // Apply ends `partial` with an error, then Set TTL succeeds over its own read.
    const applyError = draftLine({ seq: 2, tone: 'error', text: 'Partly applied.', afterRead: 1 });
    const ttlSet = keyLine({ seq: 3, afterRead: 2 });
    expect(outcomeOf(ttlSet, applyError, 2)?.text).toBe('The TTL was set.');
    // Refresh starts a later read: the success goes, and the older error stays hidden.
    expect(outcomeOf(ttlSet, applyError, 3)).toBeNull();
    // The other way round: a newer Apply success that went hides an older key error too.
    expect(
      outcomeOf(keyLine({ seq: 2, tone: 'error' }), draftLine({ seq: 3, afterRead: 1 }), 2)
    ).toBeNull();
  });

  it('shows over a key that is gone, as an unknown Delete leaves it', () => {
    expect(
      outcomeOf(keyLine({ tone: 'error', check: [KEY] }), null, 5, { answer: 'gone' })?.check
    ).toEqual([KEY]);
  });

  const table = (
    names: string[],
    next: string | null = '17',
    column = 'field'
  ): Partial<RedisInspectorState> => ({
    value: {
      shape: 'table',
      table: {
        kind: 'tabular',
        columns: [column, 'value'].map((name, ordinal) => ({
          id: `c${ordinal}`,
          ordinal,
          name,
          typeName: 'bulk',
          format: 'redis-text',
          category: 'text' as const
        })),
        rows: names.map((name) => [name, 'v']),
        completeness: {
          rowsComplete: true,
          valuesComplete: true,
          reason: 'complete',
          continuation: null,
          rerunRequired: false
        }
      }
    } as RedisInspectorState['value'],
    page: { cursor: '0', next, unit: 'fields', kept: names.length, cut: null }
  });
  const added = (
    names: (string | null)[],
    column: 'field' | 'member' | 'id' = 'field',
    nouns: readonly [string, string] = ['field', 'fields']
  ) => draftLine({ added: { column, nouns, names }, moreAt: 0 });
  /** The grid on page 1 of 100 rows, in the read's order. */
  const gridOf = (rows: number, page = 1) => ({
    order: Array.from({ length: rows }, (_, i) => i),
    pageSize: 100,
    page
  });
  const outcome = (
    draft: RedisEditOutcome,
    state: Partial<RedisInspectorState>,
    grid: ReturnType<typeof gridOf> | null,
    counts: { readCount?: number; moreCount?: number } = {}
  ) =>
    bandRows({
      state: { ...done, answer: 'ok', fact: FACT, ...state },
      database: 0,
      keyOutcome: null,
      draftOutcome: draft,
      readCount: counts.readCount ?? 1,
      moreCount: counts.moreCount ?? 0,
      grid
    }).outcome;

  it('an added part past the loaded rows offers Load more, once the read is done', () => {
    const two = gridOf(2);
    expect(outcome(added(['new']), table(['a', 'b']), two)).toMatchObject({
      text: '1 change applied. The new field is not in the loaded rows.',
      show: { kind: 'more' }
    });
    expect(outcome(added(['new', 'a', 'more']), table(['a', 'b']), two)?.text).toBe(
      '1 change applied. 2 new fields are not in the loaded rows.'
    );
    expect(outcome(added(['new', 'a']), table(['a']), gridOf(1))?.text).toBe(
      '1 change applied. 1 new field is not in the loaded rows.'
    );
    // On view, every page loaded, or the read still running: the line says only what it did.
    const plain = { text: '1 change applied.' };
    expect(outcome(added(['a']), table(['a', 'b']), two)).toEqual({
      id: 'draft',
      tone: 'success',
      ...plain
    });
    expect(outcome(added(['new']), table(['a'], null), gridOf(1))).toMatchObject(plain);
    expect(outcome(added(['new']), { ...table(['a']), phase: 'reading' }, gridOf(1))).toMatchObject(
      plain
    );
  });

  it('a part loaded on another grid page names the page, with Show it (next: null)', () => {
    // A hash of 110 fields read in one batch: Add Field puts row 111 on page 2.
    const fields = Array.from({ length: 111 }, (_, i) => `f${i}`);
    expect(outcome(added(['f110']), table(fields, null), gridOf(111))).toMatchObject({
      text: '1 change applied. The new field is on page 2.',
      show: { kind: 'page', page: 2, label: 'Show it' }
    });
    // Once the grid shows that page, the line says only what it did.
    expect(outcome(added(['f110']), table(fields, null), gridOf(111, 2))?.show).toBeUndefined();
    // A stream of 300 entries: a `*` entry is the newest, the last row, on page 3.
    const ids = Array.from({ length: 300 }, (_, i) => `${1000 + i}-0`);
    expect(
      outcome(added([null], 'id', ['entry', 'entries']), table(ids, null, 'id'), gridOf(300))
    ).toMatchObject({
      text: '1 change applied. The new entry is on page 3.',
      show: { kind: 'page', page: 3 }
    });
    // With pages left, a `*` entry is past the loaded rows.
    expect(
      outcome(added([null], 'id', ['entry', 'entries']), table(ids, '9', 'id'), gridOf(300))?.show
    ).toEqual({ kind: 'more' });
    // A sorted set of 500 members whose new score ranks 450th: page 5.
    const members = Array.from({ length: 500 }, (_, i) => `m${i}`);
    expect(
      outcome(
        added(['m449'], 'member', ['member', 'members']),
        table(members, null, 'member'),
        gridOf(500)
      )?.text
    ).toBe('1 change applied. The new member is on page 5.');
    // Two parts: on one page, and on two pages.
    expect(outcome(added(['f105', 'f106']), table(fields, null), gridOf(111))).toMatchObject({
      text: '1 change applied. 2 new fields are on page 2.',
      show: { kind: 'page', page: 2, label: 'Show page 2' }
    });
    const many = Array.from({ length: 250 }, (_, i) => `f${i}`);
    expect(outcome(added(['f240', 'f120', 'f1']), table(many, null), gridOf(250))?.text).toBe(
      '1 change applied. 2 new fields are on other pages, the first on page 2.'
    );
  });

  it('a loaded part that a filter hides says so, with no button', () => {
    const fields = Array.from({ length: 111 }, (_, i) => `f${i}`);
    // The grid shows the first 10 rows only: the filter hides row 110.
    const filtered = { order: Array.from({ length: 10 }, (_, i) => i), pageSize: 100, page: 1 };
    expect(outcome(added(['f110']), table(fields, null), filtered)).toEqual({
      id: 'draft',
      tone: 'success',
      text: '1 change applied. The new field is hidden by the filter.'
    });
    expect(outcome(added(['f110', 'f109']), table(fields, null), filtered)?.text).toBe(
      '1 change applied. 2 new fields are hidden by the filter.'
    );
  });

  it('a Load more does not end the line; another read does', () => {
    const fields = Array.from({ length: 111 }, (_, i) => `f${i}`);
    const draft = added(['f110']);
    // One Load more since the Apply's read: the line stays and names the page.
    expect(
      outcome(draft, table(fields, null), gridOf(111), { readCount: 2, moreCount: 1 })?.text
    ).toBe('1 change applied. The new field is on page 2.');
    // A Refresh after it ends the line.
    expect(
      outcome(draft, table(fields, null), gridOf(111), { readCount: 3, moreCount: 1 })
    ).toBeNull();
  });

  it('no note for a value of the reply shape, or a table with no column of the part', () => {
    expect(
      outcome(added(['new']), { value: { shape: 'reply' } as RedisInspectorState['value'] }, null)
        ?.text
    ).toBe('1 change applied.');
    expect(outcome(added(['new']), table(['a'], null, 'other'), gridOf(1))?.text).toBe(
      '1 change applied.'
    );
    expect(outcome(added(['new']), table(['a'], '5', 'other'), gridOf(1))?.show).toEqual({
      kind: 'more'
    });
  });
});

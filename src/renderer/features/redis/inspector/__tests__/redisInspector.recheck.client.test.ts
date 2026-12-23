import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import type {
  RedisDraft,
  RedisStagedChange
} from '@renderer/features/redis/inspector/redisInspector.edit';
import { base64OfText } from '@renderer/features/redis/inspector/redisInspector.editRules';
import {
  changedParts,
  draftMatchesRead,
  draftUnchecked,
  KEEP_EXISTS_TEXT,
  KEEP_LIST_TEXT,
  KEEP_TYPE_TEXT,
  KEEP_WAIT_TEXT,
  keepOpaqueText,
  keepUnseenText,
  rebasedDraft
} from '@renderer/features/redis/inspector/redisInspector.recheck';
import type { SqlCell } from '@shared/providers/tabular';
import { describe, expect, it } from 'vitest';

/**
 * Whether a read shows each staged part as the draft has it: a Refresh with nothing changed on the
 * server keeps the draft usable, and a part changed or not on view keeps it stale.
 */

const b = base64OfText;
const KEY = b('k');

function read(
  type: string,
  names: string[],
  rows: SqlCell[][],
  more: Partial<RedisInspectorState> = {}
): RedisInspectorState {
  return {
    base64: KEY,
    phase: 'done',
    goTo: false,
    answer: 'ok',
    type,
    fact: { key: KEY, state: 'ok', type, pttl: '-1' },
    value: {
      shape: 'table',
      table: {
        columns: names.map((name, ordinal) => ({ id: `c${ordinal}`, ordinal, name })),
        rows
      }
    },
    page: { cursor: '0', next: null, unit: 'fields', kept: rows.length, cut: null },
    ...more
  } as RedisInspectorState;
}

const draft = (type: RedisDraft['type'], ...changes: RedisStagedChange[]): RedisDraft => ({
  key: KEY,
  expect: type,
  type,
  changes: new Map(changes.map((one, at) => [String(at), one]))
});

describe('draftMatchesRead', () => {
  const hash = read(
    'hash',
    ['field', 'value'],
    [
      ['a', '1'],
      ['b', '2']
    ]
  );

  it('a hash: an edit and a delete of fields that read as they were, and an add of an absent one', () => {
    const changes = draft(
      'hash',
      { kind: 'hash-set', field: b('a'), before: b('1'), after: b('10') },
      { kind: 'hash-delete', field: b('b'), before: b('2') },
      { kind: 'hash-set', field: b('c'), before: null, after: b('3') }
    );
    expect(draftMatchesRead(changes, hash)).toBe(true);
  });

  it('a field another client changed, or added, does not match', () => {
    const edit = draft('hash', { kind: 'hash-set', field: b('a'), before: b('0'), after: b('1') });
    expect(draftMatchesRead(edit, hash)).toBe(false);
    const add = draft('hash', { kind: 'hash-set', field: b('b'), before: null, after: b('1') });
    expect(draftMatchesRead(add, hash)).toBe(false);
  });

  it('a part on a page not loaded is not known; another type, key or a failed read is no match', () => {
    const add = draft('hash', { kind: 'hash-set', field: b('z'), before: null, after: b('1') });
    const paged = { ...hash, page: { ...hash.page, next: '7' } } as RedisInspectorState;
    expect(draftMatchesRead(add, paged)).toBe(false);
    const ok = draft('hash', { kind: 'hash-set', field: b('a'), before: b('1'), after: b('2') });
    expect(draftMatchesRead(ok, paged)).toBe(true);
    expect(draftMatchesRead(ok, { ...hash, type: 'string' })).toBe(false);
    expect(draftMatchesRead(ok, { ...hash, base64: b('other') })).toBe(false);
    expect(draftMatchesRead(ok, { ...hash, error: 'The read failed.' })).toBe(false);
    expect(draftMatchesRead(ok, { ...hash, changedWhilePaging: true })).toBe(false);
    expect(draftMatchesRead(ok, { ...hash, phase: 'reading' })).toBe(false);
    expect(draftMatchesRead(null, hash)).toBe(false);
  });

  it('a list item with the same length, a set member, a zset score and a stream entry', () => {
    const list = read('list', ['index', 'value'], [['0', 'x']], {
      fact: {
        key: KEY,
        state: 'ok',
        type: 'list',
        pttl: '-1',
        size: { command: 'LLEN', count: '1' }
      } as never
    });
    const item = (length: string) =>
      draft('list', { kind: 'list-set', index: '0', length, before: b('x'), after: b('y') });
    expect(draftMatchesRead(item('1'), list)).toBe(true);
    expect(draftMatchesRead(item('2'), list)).toBe(false);
    const set = read('set', ['member'], [['m']]);
    expect(
      draftMatchesRead(
        draft('set', { kind: 'set-remove', member: b('m') }, { kind: 'set-add', member: b('n') }),
        set
      )
    ).toBe(true);
    expect(draftMatchesRead(draft('set', { kind: 'set-add', member: b('m') }), set)).toBe(false);
    const zset = read('zset', ['member', 'score'], [['m', '1.5']]);
    const score = (before: string | null) =>
      draft('zset', { kind: 'zset-set', member: b('m'), before, after: '2' });
    expect(draftMatchesRead(score('1.5'), zset)).toBe(true);
    expect(draftMatchesRead(score('1.50'), zset)).toBe(false);
    expect(draftMatchesRead(score(null), zset)).toBe(false);
    const stream = read('stream', ['id', 'f'], [['1-0', 'v']]);
    expect(
      draftMatchesRead(
        draft(
          'stream',
          { kind: 'stream-delete', id: '1-0' },
          { kind: 'stream-add', id: '*', fields: [[b('f'), b('w')]] }
        ),
        stream
      )
    ).toBe(true);
    expect(draftMatchesRead(draft('stream', { kind: 'stream-delete', id: '2-0' }), stream)).toBe(
      false
    );
  });

  it('a string read whole compares its bytes', () => {
    const text = new TextEncoder().encode('hello');
    const string = {
      base64: KEY,
      phase: 'done',
      goTo: false,
      answer: 'ok',
      type: 'string',
      value: { shape: 'string', chunks: [text], length: text.length },
      page: { cursor: '0', next: null, unit: 'bytes', kept: 5, cut: null }
    } as RedisInspectorState;
    const value = (before: string) =>
      draft('string', { kind: 'value-set', before: b(before), after: b('world') });
    expect(draftMatchesRead(value('hello'), string)).toBe(true);
    expect(draftMatchesRead(value('hell'), string)).toBe(false);
  });
});

describe('draftUnchecked', () => {
  const page = { cursor: '0', next: '9', unit: 'fields', kept: 1, cut: null } as const;
  const partial = read('hash', ['field', 'value'], [['a', '1']], { page });

  it('a part not on view with none on view that differs: Check them can read it', () => {
    const off = draft(
      'hash',
      { kind: 'hash-set', field: b('a'), before: b('1'), after: b('10') },
      { kind: 'hash-set', field: b('z'), before: b('5'), after: b('6') }
    );
    expect(draftMatchesRead(off, partial)).toBe(false);
    expect(draftUnchecked(off, partial)).toBe(true);
    // A part on view that differs is a change, not an unchecked part.
    const differs = draft(
      'hash',
      { kind: 'hash-set', field: b('a'), before: b('0'), after: b('10') },
      { kind: 'hash-set', field: b('z'), before: b('5'), after: b('6') }
    );
    expect(draftUnchecked(differs, partial)).toBe(false);
    // Every part on view, or a read that failed: nothing to check.
    const seen = draft('hash', { kind: 'hash-set', field: b('a'), before: b('1'), after: b('2') });
    expect(draftUnchecked(seen, partial)).toBe(false);
    expect(draftUnchecked(off, { ...partial, error: 'x' })).toBe(false);
  });
});

describe('rebasedDraft', () => {
  const now = read(
    'hash',
    ['field', 'value'],
    [
      ['a', 'theirs'],
      ['b', '2']
    ]
  );

  it("takes each part's before from the read, and drops a change the new value makes moot", () => {
    const mine = draft(
      'hash',
      { kind: 'hash-set', field: b('a'), before: b('1'), after: b('mine') },
      { kind: 'hash-delete', field: b('gone'), before: b('x') },
      { kind: 'hash-set', field: b('b'), before: b('1'), after: b('2') }
    );
    const next = rebasedDraft(mine, now);
    expect(typeof next).toBe('object');
    expect([...(next as RedisDraft).changes.values()]).toEqual([
      { kind: 'hash-set', field: b('a'), before: b('theirs'), after: b('mine') }
    ]);
  });

  it('refuses a part not on view, a changed type, a list that moved, and a read not done', () => {
    const page = { cursor: '0', next: '9', unit: 'fields', kept: 2, cut: null } as const;
    const off = draft('hash', { kind: 'hash-set', field: b('z'), before: b('1'), after: b('2') });
    expect(rebasedDraft(off, { ...now, page })).toBe(keepUnseenText(1));
    expect(keepUnseenText(1)).toBe(
      '1 edited value is not on view. Load more to show it, then try again.'
    );
    expect(rebasedDraft(off, { ...now, type: 'list', answer: 'changed' })).toBe(KEEP_TYPE_TEXT);
    expect(rebasedDraft(off, { ...now, phase: 'reading' })).toBe(KEEP_WAIT_TEXT);
    const list = read('list', ['index', 'value'], [['0', 'a']], {
      fact: { key: KEY, state: 'ok', type: 'list', pttl: '-1', size: { count: '2' } } as never
    });
    const item = draft('list', {
      kind: 'list-set',
      index: '0',
      length: '1',
      before: b('a'),
      after: b('b')
    });
    expect(rebasedDraft(item, list)).toBe(KEEP_LIST_TEXT);
  });

  /** The changes of a rebase that went through. */
  const changesOf = (next: RedisDraft | string) => {
    expect(typeof next).toBe('object');
    return [...(next as RedisDraft).changes.values()];
  };

  it('a list of the same length whose edited item changed is refused', () => {
    const list = (items: string[]) =>
      read(
        'list',
        ['index', 'value'],
        items.map((one, at) => [String(at), one]),
        {
          fact: {
            key: KEY,
            state: 'ok',
            type: 'list',
            pttl: '-1',
            size: { count: String(items.length) }
          } as never
        }
      );
    const edit = (index: string, before: string, after: string) =>
      draft('list', { kind: 'list-set', index, length: '3', before: b(before), after: b(after) });
    // LPUSH and LTRIM moved every item one place: item 1 is another item now.
    expect(rebasedDraft(edit('1', 'apple', 'apricot'), list(['new', 'x', 'apple']))).toBe(
      KEEP_LIST_TEXT
    );
    // The item as it was stays.
    expect(
      changesOf(rebasedDraft(edit('1', 'apple', 'apricot'), list(['a', 'apple', 'b'])))
    ).toEqual([
      { kind: 'list-set', index: '1', length: '3', before: b('apple'), after: b('apricot') }
    ]);
    // An item that holds the new value may be another item that moved there, so the edit is
    // refused, not dropped as done.
    expect(rebasedDraft(edit('1', 'apple', 'apricot'), list(['a', 'apricot', 'b']))).toBe(
      KEEP_LIST_TEXT
    );
    // A list of the same length shows the item's value now; a list of another length moved its
    // items, so the value at the index is another item's and is not shown.
    expect([
      ...changedParts(edit('1', 'apple', 'apricot'), list(['a', 'pear', 'b'])).values()
    ]).toEqual([b('pear')]);
    expect(changedParts(edit('1', 'apple', 'apricot'), list(['new', 'a', 'pear', 'b'])).size).toBe(
      0
    );
  });

  it('an add over a field or a scored member another client added is refused', () => {
    const add = draft('hash', { kind: 'hash-set', field: b('a'), before: null, after: b('mine') });
    expect(rebasedDraft(add, now)).toBe(KEEP_EXISTS_TEXT);
    const same = draft('hash', {
      kind: 'hash-set',
      field: b('a'),
      before: null,
      after: b('theirs')
    });
    expect(changesOf(rebasedDraft(same, now))).toEqual([]);
    const zset = read('zset', ['member', 'score'], [['m', '3']]);
    const member = (after: string) =>
      draft('zset', { kind: 'zset-set', member: b('m'), before: null, after });
    expect(rebasedDraft(member('2'), zset)).toBe(KEEP_EXISTS_TEXT);
    expect(changesOf(rebasedDraft(member('3'), zset))).toEqual([]);
  });

  it('a zset score, a set, a stream and a deleted field rebase by their own rules', () => {
    const zset = read('zset', ['member', 'score'], [['m', '3']]);
    expect(
      changesOf(
        rebasedDraft(
          draft(
            'zset',
            { kind: 'zset-set', member: b('m'), before: '1', after: '2' },
            { kind: 'zset-remove', member: b('gone'), before: '5' }
          ),
          zset
        )
      )
    ).toEqual([{ kind: 'zset-set', member: b('m'), before: '3', after: '2' }]);
    const set = read('set', ['member'], [['m']]);
    expect(
      changesOf(
        rebasedDraft(
          draft(
            'set',
            { kind: 'set-add', member: b('m') },
            { kind: 'set-add', member: b('n') },
            { kind: 'set-remove', member: b('o') }
          ),
          set
        )
      )
    ).toEqual([{ kind: 'set-add', member: b('n') }]);
    const stream = read('stream', ['id', 'f'], [['1-0', 'v']]);
    expect(
      changesOf(
        rebasedDraft(
          draft(
            'stream',
            { kind: 'stream-delete', id: '2-0' },
            { kind: 'stream-add', id: '*', fields: [[b('f'), b('w')]] }
          ),
          stream
        )
      )
    ).toEqual([{ kind: 'stream-add', id: '*', fields: [[b('f'), b('w')]] }]);
    // A field the other client deleted: the edit writes it again, as an add.
    const hash = read('hash', ['field', 'value'], [['b', '2']]);
    expect(
      changesOf(
        rebasedDraft(
          draft('hash', { kind: 'hash-set', field: b('a'), before: b('1'), after: b('mine') }),
          hash
        )
      )
    ).toEqual([{ kind: 'hash-set', field: b('a'), before: null, after: b('mine') }]);
  });

  it('a string takes the value read whole as its before', () => {
    const bytes = new TextEncoder().encode('theirs');
    const string = {
      base64: KEY,
      phase: 'done',
      goTo: false,
      answer: 'ok',
      type: 'string',
      value: { shape: 'string', chunks: [bytes], length: bytes.length },
      page: { cursor: '0', next: null, unit: 'bytes', kept: bytes.length, cut: null }
    } as RedisInspectorState;
    expect(
      changesOf(
        rebasedDraft(
          draft('string', { kind: 'value-set', before: b('mine0'), after: b('mine') }),
          string
        )
      )
    ).toEqual([{ kind: 'value-set', before: b('theirs'), after: b('mine') }]);
    // A value read in part cannot be compared here: Load more does not help.
    const partial = { ...string, page: { ...string.page, next: '6' } } as RedisInspectorState;
    expect(
      rebasedDraft(
        draft('string', { kind: 'value-set', before: b('mine0'), after: b('mine') }),
        partial
      )
    ).toBe(keepOpaqueText(1));
  });

  it('a cut or a binary cell on view is not "not on view"; Check them can read it', () => {
    const cells = read(
      'hash',
      ['field', 'value'],
      [
        ['a', { kind: 'truncated', prefix: 'th', originalBytes: 2_000_000 }],
        ['c', { kind: 'bytes', hex: 'ff', originalBytes: 1 }]
      ]
    );
    const edits = draft(
      'hash',
      { kind: 'hash-set', field: b('a'), before: b('1'), after: b('2') },
      { kind: 'hash-set', field: b('c'), before: b('1'), after: b('2') }
    );
    expect(rebasedDraft(edits, cells)).toBe(keepOpaqueText(2));
    expect(keepOpaqueText(1)).toBe(
      '1 edited value cannot be compared in this view. Copy the draft and run it in a console, or discard the changes.'
    );
    expect(draftUnchecked(edits, cells)).toBe(true);
    expect(draftMatchesRead(edits, cells)).toBe(false);
  });
});

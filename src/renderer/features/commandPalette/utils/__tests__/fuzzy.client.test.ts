/**
 * The palette's two pure matchers, `fuzzyMatch` and `findCodeSnippet`, tested directly rather than
 * through the controller's ranked output.
 *
 * Scores are deliberately compared *relatively* rather than pinned to numbers: what the bonuses
 * exist for is ordering, and the constants are tuning.
 */

import { findCodeSnippet, fuzzyMatch } from '@renderer/features/commandPalette/utils/fuzzy';
import { describe, expect, it } from 'vitest';

const score = (text: string, query: string): number => {
  const match = fuzzyMatch(text, query);
  if (!match) throw new Error(`expected "${query}" to match "${text}"`);
  return match.score;
};

describe('fuzzyMatch', () => {
  it('lights the whole word when the query is in the text, at a word start first', () => {
    // Not the "o" of "Slow" and then "rders".
    expect(fuzzyMatch('Slow orders', 'orders')?.positions).toEqual([5, 6, 7, 8, 9, 10]);
    // "ord" is inside "word" and starts "orders": the word start wins.
    expect(fuzzyMatch('word orders', 'ord')?.positions).toEqual([5, 6, 7]);
    // Not a substring: the subsequence.
    expect(fuzzyMatch('Slow orders', 'sor')?.positions).toEqual([0, 2, 6]);
  });

  it('returns null for an empty query or empty text', () => {
    expect(fuzzyMatch('users', '')).toBeNull();
    expect(fuzzyMatch('', 'users')).toBeNull();
  });

  it('returns null when the query is not a subsequence', () => {
    expect(fuzzyMatch('users', 'xyz')).toBeNull();
    // Order matters — the same characters in the wrong order do not match.
    expect(fuzzyMatch('users', 'sresu')).toBeNull();
  });

  it('matches a subsequence and reports the matched indices', () => {
    expect(fuzzyMatch('users', 'usrs')?.positions).toEqual([0, 1, 3, 4]);
  });

  it('is case-insensitive, and the positions index the original text', () => {
    expect(fuzzyMatch('MyUsers', 'us')?.positions).toEqual([2, 3]);
    expect(fuzzyMatch('ORDERS', 'ord')?.positions).toEqual([0, 1, 2]);
  });

  it('scores a contiguous substring above a scattered subsequence', () => {
    expect(score('users', 'users')).toBeGreaterThan(score('u1s2e3r4s', 'users'));
  });

  it('rewards a match at the very start over one in the middle', () => {
    expect(score('users', 'u')).toBeGreaterThan(score('xusers', 'u'));
  });

  it('rewards a word-boundary start', () => {
    // The space before "users" is a boundary; "shopusers" has none.
    expect(score('shop users', 'users')).toBeGreaterThan(score('shopusers', 'users'));
  });

  it('rewards a camelCase boundary', () => {
    expect(score('userProfile', 'p')).toBeGreaterThan(score('userprofile', 'p'));
  });

  it('prefers the shorter haystack for the same query', () => {
    expect(score('users', 'users')).toBeGreaterThan(score('users_archive_2024', 'users'));
  });
});

describe('findCodeSnippet', () => {
  it('returns null without code or without a query', () => {
    expect(findCodeSnippet(null, 'users')).toBeNull();
    expect(findCodeSnippet(undefined, 'users')).toBeNull();
    expect(findCodeSnippet('db.users.find({})', '')).toBeNull();
  });

  it('returns null when the query is not a contiguous substring', () => {
    // Unlike `fuzzyMatch`, code matching is substring-only — a fuzzy subsequence
    // over a code blob matches almost everything.
    expect(findCodeSnippet('db.users.find({})', 'usrs')).toBeNull();
  });

  it('returns the whole line and the matched indices for a one-line snippet', () => {
    const snippet = findCodeSnippet('db.users.find({})', 'users');
    expect(snippet?.text).toBe('db.users.find({})');
    expect(snippet?.positions).toEqual([3, 4, 5, 6, 7]);
  });

  it('picks the matching line out of a multi-line blob and drops its indentation', () => {
    const code = ['const q = [', '    db.orders.aggregate([{ $match: {} }])', '];'].join('\n');

    const snippet = findCodeSnippet(code, 'aggregate');

    expect(snippet?.text).toBe('db.orders.aggregate([{ $match: {} }])');
    // Indices are relative to the returned (de-indented) text.
    expect(snippet?.text.slice(snippet.positions[0], snippet.positions[0]! + 9)).toBe('aggregate');
  });

  it('is case-insensitive about where the match is', () => {
    const snippet = findCodeSnippet('db.Users.find({})', 'users');
    expect(snippet?.positions).toEqual([3, 4, 5, 6, 7]);
  });

  it('windows a long line around a late match, with a leading ellipsis', () => {
    const line = `db.collection('orders').aggregate([${'/* pad */'.repeat(12)} $match ]);`;
    const snippet = findCodeSnippet(line, '$match');

    expect(snippet?.text.startsWith('…')).toBe(true);
    expect(snippet?.text.length).toBeLessThanOrEqual(91);
    const start = snippet?.positions[0] ?? 0;
    expect(snippet?.text.slice(start, start + 6)).toBe('$match');
  });

  it('truncates a long line with a trailing ellipsis when the match is near the start', () => {
    const line = `db.users.find({ ${'a'.repeat(200)} })`;
    const snippet = findCodeSnippet(line, 'users');

    expect(snippet?.text.startsWith('db.users.find(')).toBe(true);
    expect(snippet?.text.endsWith('…')).toBe(true);
    expect(snippet?.positions).toEqual([3, 4, 5, 6, 7]);
  });

  it('trims trailing whitespace off the snippet', () => {
    expect(findCodeSnippet('db.users.find({})    \nnext', 'users')?.text).toBe('db.users.find({})');
  });
});

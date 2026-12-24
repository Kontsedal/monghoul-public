import { describe, expect, it } from 'bun:test';
import { searchMatchShown } from '@sidecar/mcp/tools/workspace/redisConsoleView';

/**
 * `tab_search` finds a Redis console only by the text an assistant may see: a match on a masked
 * line would tell the line one character at a time.
 */
describe('searchMatchShown', () => {
  const row = (code: string, title = 'db0 console') => ({ type: 'redis', title, code });

  it('drops a console that matches only in a masked line', () => {
    const typed = row('GET str:plain\nAUTH admin hunter2');
    for (const query of ['AUTH admin h', 'hunter2', 'admin', 'h_nter', 'adm%2']) {
      expect(searchMatchShown(typed, query), query).toBe(false);
    }
  });

  it('keeps a console that matches in its title or a shown line, as SQLite LIKE does', () => {
    const typed = row('GET str:plain\nAUTH admin hunter2', 'Sessions');
    for (const query of [
      'str:plain',
      'STR:PLAIN',
      'get%plain',
      'str_plain',
      'sess',
      'AUTH <hidden>'
    ]) {
      expect(searchMatchShown(typed, query), query).toBe(true);
    }
    // A regular expression's own marks are plain text.
    expect(searchMatchShown(row('GET a.b'), 'a.b')).toBe(true);
    expect(searchMatchShown(row('GET axb'), 'a.b')).toBe(false);
  });

  it('keeps any other row, and every row with no query', () => {
    expect(searchMatchShown({ type: 'query', title: 't', code: 'x' }, 'zzz')).toBe(true);
    expect(searchMatchShown(row('AUTH admin hunter2'), undefined)).toBe(true);
    expect(searchMatchShown({ ...row(''), code: null }, 'db0')).toBe(true);
  });
});

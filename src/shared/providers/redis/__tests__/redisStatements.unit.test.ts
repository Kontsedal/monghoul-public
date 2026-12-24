import { describe, expect, it } from 'bun:test';
import { pickRedisStatement, redisStatements } from '@shared/providers/redis/redisStatements';

/**
 * The statements of a console text: one rule for the editor's marks and the route's pick.
 */

const spans = (text: string) =>
  redisStatements(text).map((s) => text.slice(s.startUtf16, s.endUtf16));

describe('redisStatements', () => {
  it('makes one statement of each command line, and skips blank lines', () => {
    expect(spans('GET a\n\nHGETALL h\n  \nTYPE k')).toEqual(['GET a', 'HGETALL h', 'TYPE k']);
    expect(redisStatements('GET a\nTYPE k').map((s) => [s.line, s.command])).toEqual([
      [0, 'GET'],
      [1, 'TYPE']
    ]);
  });

  it('makes one statement of a MULTI block through its EXEC, and of an open block to the end', () => {
    expect(spans('GET a\nMULTI\nGET b\nGET c\nEXEC\nTYPE k')).toEqual([
      'GET a',
      'MULTI\nGET b\nGET c\nEXEC',
      'TYPE k'
    ]);
    expect(spans('MULTI\nGET b\n\nGET c')).toEqual(['MULTI\nGET b\n\nGET c']);
    expect(redisStatements('MULTI\nGET b\nEXEC')[0]?.command).toBe('MULTI');
    // A block's own MULTI and EXEC are its shape, not refused commands; a block with no EXEC is.
    expect(redisStatements('MULTI\nGET b\nEXEC')[0]?.refusal).toBeUndefined();
    const [open] = redisStatements('MULTI\nGET b');
    expect([typeof open?.refusal, open?.refusalAt]).toEqual(['string', 0]);
    expect(typeof redisStatements('EXEC')[0]?.refusal).toBe('string');
  });

  it('marks a token error, a refusal and a write; a block takes its commands marks', () => {
    const [bad] = redisStatements('GET "a');
    expect(bad?.error?.code).toBe('unterminated-quote');
    const [keys] = redisStatements('KEYS *');
    expect([keys?.command, typeof keys?.refusal, keys?.write]).toEqual(['KEYS', 'string', false]);
    const [set] = redisStatements('SET k v');
    expect([set?.refusal, set?.write]).toEqual([undefined, true]);
    const [block] = redisStatements('MULTI\nGET a\nSET k v\nKEYS *\nEXEC');
    expect([block?.write, typeof block?.refusal]).toEqual([true, 'string']);
    const [open] = redisStatements('MULTI\nGET "b');
    expect(open?.error?.code).toBe('unterminated-quote');
  });

  it('counts offsets in UTF-16, with an astral character and CRLF text', () => {
    const text = 'GET 😀\r\nTYPE k';
    const [first, second] = redisStatements(text);
    expect([first?.startUtf16, first?.endUtf16]).toEqual([0, 7]);
    expect(text.slice(second?.startUtf16, second?.endUtf16)).toBe('TYPE k');
  });
});

describe('pickRedisStatement', () => {
  const text = 'GET a\n\nHGETALL h\nTYPE k';
  const at = (caret: number, start = caret, end = caret) =>
    pickRedisStatement(text, { start, end, caret })?.text;

  it('takes the statement that holds the caret, else the next, else the last', () => {
    expect(at(2)).toBe('GET a');
    expect(at(6)).toBe('HGETALL h');
    expect(at(text.length)).toBe('TYPE k');
  });

  it('takes a selection that holds a command; a selection of only blanks runs nothing', () => {
    expect(pickRedisStatement(text, { start: 7, end: 14, caret: 14 })).toEqual({
      text: 'HGETALL',
      startUtf16: 7,
      endUtf16: 14
    });
    // The blank lines between GET and HGETALL: never the command at the caret.
    expect(at(1, 5, 7)).toBeUndefined();
  });

  it('answers null for a text with no command', () => {
    expect(pickRedisStatement('  \n\n', { start: 0, end: 0, caret: 0 })).toBeNull();
  });
});

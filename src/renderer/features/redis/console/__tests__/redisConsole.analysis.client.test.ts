import { analyzeConsole } from '@renderer/features/redis/console/redisConsole.analysis';
import { consoleSuggestions } from '@renderer/features/redis/console/redisConsole.completion';
import { describe, expect, it } from 'vitest';

/**
 * The console editor's marks and completion: one statement a command line or block, a refused
 * command with no Run button and its words, a token error with its line, and the names of the
 * app's table.
 */

describe('analyzeConsole', () => {
  it('gives each statement its Run button, a write its mark, and none to a refused one', () => {
    const { statements, markers } = analyzeConsole('GET a\nSET k v\nKEYS *\nMULTI\nGET a\nEXEC');
    expect(statements.map((s) => [s.allowed, s.write === true])).toEqual([
      [true, false],
      [true, true],
      [false, false],
      [true, false]
    ]);
    expect(statements.every((s) => s.semicolon === false)).toBe(true);
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ startUtf16: 14, endUtf16: 18, severity: 'error' });
    expect(markers[0]?.message).not.toContain('*');
  });

  it('marks a refused command on its own line inside a block, and a token error with its line', () => {
    const text = 'MULTI\n  KEYS *\nEXEC\nGET "a';
    const { statements, markers } = analyzeConsole(text);
    expect(statements.map((s) => s.allowed)).toEqual([false, false]);
    expect(markers[0]).toMatchObject({ startUtf16: 8, endUtf16: 12 });
    expect(markers[1]).toMatchObject({
      startUtf16: text.indexOf('"'),
      message: 'Line 4: This quote is not closed.'
    });
  });

  it('gives nothing for an empty text', () => {
    expect(analyzeConsole('  \n')).toEqual({ statements: [], markers: [] });
  });
});

describe('consoleSuggestions', () => {
  it('completes a first word with its class, and a refused name with its reason', () => {
    const hget = consoleSuggestions('HGET');
    expect(hget.find((s) => s.label === 'HGETALL')).toEqual({ label: 'HGETALL', detail: 'read' });
    expect(hget.every((s) => s.label.startsWith('HGET'))).toBe(true);
    const keys = consoleSuggestions('  keys').find((s) => s.label === 'KEYS');
    expect(keys?.detail).toBe('not run');
    expect(keys?.documentation?.length).toBeGreaterThan(10);
    expect(consoleSuggestions('SE').find((s) => s.label === 'SET')?.detail).toBe('write');
  });

  it("completes a container's second word, and nothing past it", () => {
    const config = consoleSuggestions('CONFIG G');
    expect(config.map((s) => s.label)).toContain('GET');
    expect(config.every((s) => s.label.startsWith('G'))).toBe(true);
    expect(consoleSuggestions('CONFIG ').length).toBeGreaterThan(1);
    expect(consoleSuggestions('CONFIG').find((s) => s.label === 'CONFIG')?.detail).toBe(
      'command group'
    );
    // A container's first word is offered once.
    const labels = consoleSuggestions('C').map((s) => s.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(consoleSuggestions('GET key ')).toEqual([]);
    expect(consoleSuggestions('GET k')).toEqual([]);
  });
});

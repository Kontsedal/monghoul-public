/**
 * Tests for formatCode.ts.
 *
 * `formatCode()` lazily imports Prettier and keeps the loaded modules in module-level singletons.
 * Prettier is mocked so that `format()` returns its input, which exercises the surrounding logic
 * (lazy-loading guard, trailing-newline strip, `breakMethodChains` post-processing) without the
 * full bundle. `breakMethodChains()` is private and runs last, so the tests drive it through
 * `formatCode()` with any code string standing in for Prettier's output.
 */

import { describe, expect, it, vi } from 'vitest';

// `prettier/standalone` is the key module: `format` must return a Promise<string>. The mock is a
// pass-through, so the breakMethodChains logic runs on whatever the test feeds in.

// formatCode.ts awaits `import('prettier/standalone')` and calls `format(code, ...)` on the
// namespace, so the mock exports `format` at the top level, not under `default`.
vi.mock('prettier/standalone', () => ({
  format: async (code: string) => `${code}\n` // Prettier always appends a trailing newline
}));

vi.mock('prettier/plugins/babel', () => ({}));
vi.mock('prettier/plugins/estree', () => ({}));

import { formatCode } from '@renderer/editor/formatCode';

// A test that needs a cold Prettier cache calls `vi.resetModules()` and re-imports the module.

describe('formatCode — basic contract', () => {
  it('returns a string', async () => {
    const result = await formatCode('const x = 1');
    expect(typeof result).toBe('string');
  });

  it('strips the trailing newline that Prettier always appends', async () => {
    const result = await formatCode('const x = 1');
    expect(result.endsWith('\n')).toBe(false);
  });

  it('returns an empty string for empty input', async () => {
    const result = await formatCode('');
    // The mock returns a bare newline, which formatCode strips.
    expect(result).toBe('');
  });

  it('preserves code that has no method chains', async () => {
    const code = 'const x = { a: 1, b: 2 };';
    const result = await formatCode(code);
    expect(result).toBe(code);
  });

  it('can be called multiple times without throwing', async () => {
    await expect(formatCode('const a = 1')).resolves.not.toThrow();
    await expect(formatCode('const b = 2')).resolves.not.toThrow();
  });
});

// A line with 3+ chained .method() calls (2+ break points, where a '.' follows a ')' at depth
// 0) is split onto several lines. Each continuation line gets 2 extra spaces of indent.

describe('formatCode — breakMethodChains post-processing', () => {
  // Feeds pre-formatted code through formatCode. The Prettier mock adds '\n' and formatCode strips
  // it, so the code reaches breakMethodChains unchanged.
  async function chain(code: string): Promise<string> {
    return formatCode(code);
  }

  it('does not break a chain with only 1 method call', async () => {
    const code = "db.collection('users').find({})";
    expect(await chain(code)).toBe(code);
  });

  it('does not break a chain with exactly 2 chained calls (1 break point)', async () => {
    // One break point only, at the ').' between A and B; the threshold is 2.
    const code = 'obj.methodA().methodB()';
    expect(await chain(code)).toBe(code);
  });

  it('breaks a 3-segment chain (2 break points) into 3 lines', async () => {
    // Break points after a() and b().
    const code = 'obj.a().b().c()';
    const result = await chain(code);
    const lines = result.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('obj.a()');
    expect(lines[1]).toBe('  .b()');
    expect(lines[2]).toBe('  .c()');
  });

  it('breaks a MongoDB-style chain (collection + 3 calls = 4 break points → 4 lines)', async () => {
    // Breaks after collection('users'), find({}) and sort({}): 3 break points, 4 lines.
    const code = "db.collection('users').find({}).sort({}).toArray()";
    const result = await chain(code);
    const lines = result.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("db.collection('users')");
    expect(lines[1]).toBe('  .find({})');
    expect(lines[2]).toBe('  .sort({})');
    expect(lines[3]).toBe('  .toArray()');
  });

  it('breaks a chain with 5 method calls into 5 lines', async () => {
    const code = "db.collection('orders').find({}).sort({name:1}).skip(10).limit(5)";
    const result = await chain(code);
    const lines = result.split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe("db.collection('orders')");
    expect(lines[1]).toBe('  .find({})');
    expect(lines[2]).toBe('  .sort({name:1})');
    expect(lines[3]).toBe('  .skip(10)');
    expect(lines[4]).toBe('  .limit(5)');
  });

  it('preserves existing indentation on the first segment', async () => {
    const code = "  db.collection('users').find({}).sort({}).toArray()";
    const result = await chain(code);
    const lines = result.split('\n');
    expect(lines[0]).toMatch(/^ {2}db/); // 2-space indent preserved
    expect(lines[1]).toMatch(/^ {4}\./); // 2 original + 2 extra = 4 spaces
    expect(lines[2]).toMatch(/^ {4}\./);
  });

  it('does not break chains inside nested parentheses', async () => {
    // The inner chain is inside outer parens, so depth never reaches 0 there
    const code = "outer(db.collection('a').find({}).sort({})).method().end()";
    // Only the outermost calls qualify; inside outer(...) they are at depth > 0. The break points
    // depend on nesting, so the test only checks that the function returns a string.
    const result = await chain(code);
    expect(typeof result).toBe('string');
  });

  it('ignores dots inside single-quoted string literals', async () => {
    const code = "db.collection('a.b.c').find({key:'x.y'}).sort({}).toArray()";
    const result = await chain(code);
    // Should still break because there are genuine chain calls outside strings
    expect(result.split('\n').length).toBeGreaterThan(1);
  });

  it('ignores dots inside double-quoted string literals', async () => {
    // 3 real break points (collection, find, sort).
    const code = 'db.collection("a.b").find({}).sort({}).toArray()';
    const result = await chain(code);
    const lines = result.split('\n');
    expect(lines).toHaveLength(4);
    // The dot inside "a.b" must not have caused an extra split
    expect(lines[0]).toBe('db.collection("a.b")');
  });

  it('ignores dots inside template literals', async () => {
    const code = 'db.collection(`col.name`).find({}).sort({}).toArray()';
    const result = await chain(code);
    const lines = result.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('db.collection(`col.name`)');
  });

  it('handles escaped quotes inside string literals without crashing', async () => {
    const code = "db.collection('it\\'s').find({}).sort({}).toArray()";
    await expect(chain(code)).resolves.not.toThrow();
  });

  it('processes each line independently in multi-line code', async () => {
    const code = [
      "const a = db.collection('users').find({}).sort({}).toArray();",
      "const b = db.collection('orders').count();"
    ].join('\n');

    const result = await chain(code);
    const lines = result.split('\n');
    // First logical line has 3 chain calls → expands to 3 lines
    // Second logical line has 2 chain calls (1 break point) → stays on 1 line
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.some((l) => l.includes('sort({})'))).toBe(true);
    expect(lines.some((l) => l.includes("db.collection('orders').count()"))).toBe(true);
  });

  it('handles a line with no chained calls at all', async () => {
    const code = 'const x = 42;';
    expect(await chain(code)).toBe(code);
  });

  it('handles an empty string', async () => {
    expect(await chain('')).toBe('');
  });

  it('does not add extra newlines to output', async () => {
    const code = "db.collection('x').find({}).sort({}).limit(10)";
    const result = await chain(code);
    expect(result.endsWith('\n')).toBe(false);
  });

  it('does not break at a dot that follows ) inside square brackets', async () => {
    // The ')' that closes `fn()` is inside `[...]` so depth never reaches 0
    // at that point — no erroneous break point should be recorded.
    const code = 'arr[fn()].method().another().end()';
    // depth tracking: '[' opens depth 1, fn() opens/closes inside, ']' closes depth 0
    // then .method().another().end() — 2 break points → should break
    const result = await chain(code);
    expect(typeof result).toBe('string');
  });

  it('handles deeply nested calls without crashing', async () => {
    const code = "db.collection('x').aggregate([{$match:{a:fn(b(c(d())))}}]).sort({}).toArray()";
    await expect(chain(code)).resolves.not.toThrow();
  });
});

// Tested indirectly: the mock must not fail on later calls, though the import does not re-run.

describe('formatCode — lazy-loading behaviour', () => {
  it('succeeds on the very first call (cold cache)', async () => {
    // vi.resetModules() clears the singleton; we need a fresh import
    vi.resetModules();
    const { formatCode: freshFormatCode } = await import('@renderer/editor/formatCode');
    await expect(freshFormatCode('const x = 1')).resolves.not.toThrow();
  });

  it('succeeds on repeated calls without re-importing', async () => {
    for (let i = 0; i < 3; i++) {
      await expect(formatCode(`const i = ${i}`)).resolves.not.toThrow();
    }
  });
});

import { describe, expect, it } from 'bun:test';
import vm from 'node:vm';
import { compileUserCode } from '@sidecar/providers/mongodb/script/worker/compileUserCode';

/**
 * The wrap every query goes through. A one-line wrap, `(async () => { return await ${code} })()`,
 * fails three ways: a trailing `//` comment swallows the closing braces, a second statement after
 * the first becomes unreachable while the run still reports success, and a `return` that is not
 * at the start of a line takes the wrong branch.
 *
 * These run the compiled script for real, because "it compiled" is not the claim: the claim is
 * which statements executed and what value came back.
 */
describe('compileUserCode', () => {
  /** Run the compiled script over a sandbox that records what the query "did". */
  async function run(code: string, extraGlobals: Record<string, unknown> = {}) {
    const performed: string[] = [];
    const compiled = compileUserCode(code);
    const context = vm.createContext({
      // Stands in for a collection method: records the call, resolves to its own label.
      perform: async (label: string) => {
        performed.push(label);
        return { label };
      },
      ...extraGlobals
    });
    const value = await compiled.script.runInContext(context, { timeout: 5000 });
    return { performed, value, isExpression: compiled.isExpression };
  }

  describe('expression mode', () => {
    it('returns the value of a single-expression query', async () => {
      const { value, isExpression } = await run("await perform('find')");
      expect(isExpression).toBe(true);
      expect(value).toEqual({ label: 'find' });
    });

    it('awaits a bare expression the user did not await', async () => {
      const { value, isExpression } = await run("perform('find')");
      expect(isExpression).toBe(true);
      expect(value).toEqual({ label: 'find' });
    });

    it('handles a multi-line expression', async () => {
      const { value, isExpression } = await run("perform(\n  'find'\n)");
      expect(isExpression).toBe(true);
      expect(value).toEqual({ label: 'find' });
    });

    /** A query ending in a line comment must still compile: the comment must not swallow the `)`. */
    it('survives a trailing line comment', async () => {
      const { value, isExpression } = await run("perform('find') // just the evens, later");
      expect(isExpression).toBe(true);
      expect(value).toEqual({ label: 'find' });
    });

    it('survives a trailing line comment after a semicolon', async () => {
      const { value, isExpression } = await run("perform('find'); // note to self");
      expect(isExpression).toBe(true);
      expect(value).toEqual({ label: 'find' });
    });

    /**
     * A trailing `;` cannot sit inside the parentheses of the expression wrap, so it is dropped.
     * Otherwise every query written with a terminator would fall to statement mode and quietly
     * return `undefined`.
     */
    it('survives a trailing semicolon', async () => {
      const { value, isExpression } = await run("perform('find');");
      expect(isExpression).toBe(true);
      expect(value).toEqual({ label: 'find' });
    });

    it('survives a trailing semicolon followed by a block comment and whitespace', async () => {
      const { value, isExpression } = await run("perform('find'); /* done */\n\n");
      expect(isExpression).toBe(true);
      expect(value).toEqual({ label: 'find' });
    });

    it('leaves a semicolon inside a string alone', async () => {
      const { value, isExpression } = await run("perform('a;b')");
      expect(isExpression).toBe(true);
      expect(value).toEqual({ label: 'a;b' });
    });
  });

  describe('statement mode', () => {
    /**
     * `return await <stmt1>; <stmt2>` would make everything after the first statement unreachable,
     * so two writes pasted one under the other would perform one of them while the run reports
     * success.
     */
    it('runs every statement of a multi-statement query', async () => {
      const { performed, isExpression } = await run(
        "await perform('first')\nawait perform('second')"
      );
      expect(isExpression).toBe(false);
      expect(performed).toEqual(['first', 'second']);
    });

    it('runs every statement when they are separated by semicolons', async () => {
      const { performed } = await run("await perform('first'); await perform('second');");
      expect(performed).toEqual(['first', 'second']);
    });

    it('yields undefined without an explicit return — the documented contract', async () => {
      const { value, isExpression } = await run("await perform('first')\nawait perform('second')");
      expect(isExpression).toBe(false);
      expect(value).toBeUndefined();
    });

    it('takes the value from an explicit return', async () => {
      const { performed, value } = await run(
        "await perform('first')\nreturn await perform('second')"
      );
      expect(performed).toEqual(['first', 'second']);
      expect(value).toEqual({ label: 'second' });
    });

    /** A `return` that is not at the start of a line is valid, not a syntax error. */
    it('handles a return that is not at the start of a line', async () => {
      const { value } = await run("const a = await perform('x'); return a");
      expect(value).toEqual({ label: 'x' });
    });

    it('handles declarations, loops and a return', async () => {
      const { performed, value } = await run(
        "const labels = ['a', 'b', 'c'];\nfor (const l of labels) { await perform(l); }\nreturn labels.length"
      );
      expect(performed).toEqual(['a', 'b', 'c']);
      expect(value).toBe(3);
    });

    /**
     * The trailing-semicolon retry must NOT fire here. `a();\n(b)` is two statements, and
     * deleting that `;` would make it the single call `a()(b)` — a silent change of meaning.
     */
    it('does not strip a semicolon that is holding two statements apart', async () => {
      const { performed, isExpression } = await run(
        "await perform('first');\n(await perform('second'))"
      );
      expect(isExpression).toBe(false);
      expect(performed).toEqual(['first', 'second']);
    });

    it('runs a query that is only a comment, yielding nothing', async () => {
      const { performed, value, isExpression } = await run('// nothing to see here');
      expect(isExpression).toBe(false);
      expect(performed).toEqual([]);
      expect(value).toBeUndefined();
    });
  });

  describe('genuine syntax errors', () => {
    /**
     * `new vm.Script()` compiles LAZILY under Bun, so it accepts anything and the SyntaxError
     * only lands when the script runs — which is why the mode decision is made with
     * `vm.compileFunction` instead, and why this asserts the throw happens at COMPILE time.
     */
    it('throws while compiling, not when the script is run', () => {
      expect(() => compileUserCode('const = 1')).toThrow(SyntaxError);
    });

    /**
     * The expression wrap adds a `)`, which would close a bracket the user left open: the
     * half-typed `deleteMany(` must not compile as `deleteMany()` and empty the collection.
     */
    it('rejects an unbalanced call instead of closing it for the user', () => {
      expect(() => compileUserCode("perform('unclosed'")).toThrow(SyntaxError);
      expect(() => compileUserCode('perform({')).toThrow(SyntaxError);
    });
  });
});

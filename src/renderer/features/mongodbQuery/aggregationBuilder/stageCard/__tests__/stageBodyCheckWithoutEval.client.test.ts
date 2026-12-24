import { checkStageBody } from '@renderer/features/mongodbQuery/aggregationBuilder/stageCard/stageBodyCheck';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * The stage row's syntax check under the webview's Content Security Policy, which allows no
 * `eval`. The check used to compile the body with `new Function`: under the policy that throws an
 * `EvalError`, the check swallowed it, and a broken stage was no longer flagged.
 */

/** What the old check said: compile with `new Function`, a `SyntaxError` is a syntax error. */
function oldVerdict(body: string): 'syntax error' | 'ok' {
  try {
    new Function(`return (${body}\n)`);
    return 'ok';
  } catch (error) {
    return error instanceof SyntaxError ? 'syntax error' : 'ok';
  }
}

const verdict = (body: string) =>
  checkStageBody('$match', body)?.label === 'Syntax error' ? 'syntax error' : 'ok';

const BODIES = [
  ['a valid stage', '{ status: "paid", total: { $gt: 100 } }'],
  ['a missing closing brace', '{ status: "paid"'],
  ['a missing value', '{ a: }'],
  ['a trailing comma', '{ a: 1, b: 2, }'],
  ['a regex literal', '{ name: /^ann?a$/i }'],
  ['a broken regex literal', '{ name: /(/ }'],
  ['a template string', '{ label: `order ${1 + 1}` }'],
  ['an operator typo, which is not a syntax error', '{ total: { $gtt: 100 } }'],
  ['a variable from the kept code', 'filter'],
  ['a call', 'NumberInt(5)'],
  ['a line comment at the end', '{ a: 1 } // note'],
  ['a block comment', '/* paid */ { paid: true }'],
  ['an await outside an async function', 'await load()'],
  ['two values with no comma', '{ a: 1 b: 2 }'],
  ['a spread', '{ ...base, a: 1 }'],
  ['an arrow function', '{ $where: () => true }'],
  ['an unclosed string', '{ a: "paid }']
] as const;

describe('the stage syntax check', () => {
  const realFunction = globalThis.Function;
  afterEach(() => {
    globalThis.Function = realFunction;
  });

  it('gives the same verdict as the old check for each body', () => {
    const rows = BODIES.map(([name, body]) => ({ name, verdict: verdict(body) }));
    expect(rows).toEqual(BODIES.map(([name, body]) => ({ name, verdict: oldVerdict(body) })));
  });

  it('still flags a broken stage when the page allows no eval', () => {
    // What the Content Security Policy does to the Function constructor.
    globalThis.Function = function blocked() {
      throw new EvalError('Evaluating a string as JavaScript violates the policy');
    } as unknown as FunctionConstructor;

    expect(checkStageBody('$match', '{ status: "paid"')?.label).toBe('Syntax error');
    expect(checkStageBody('$match', '{ status: "paid" }')).toBeNull();
  });

  it('names where the error is, in the body as written', () => {
    expect(checkStageBody('$match', '{\n  a: 1\n  b: 2\n}')?.message).toBe(
      'Unexpected token on line 3, column 3.'
    );
  });
});

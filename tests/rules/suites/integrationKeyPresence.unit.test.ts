import { describe, expect, it } from 'bun:test';
import {
  dottedName,
  type Node,
  readSources,
  type SourceFile,
  sampleSource,
  testFiles
} from '@tests/helpers/sourceCode';

/**
 * A server-integration case asserts the value of a field, never `'key' in answer`. The suite
 * calls the routes through tRPC's direct caller, which keeps a key whose value is `undefined`.
 * The HTTP link drops that key, so `'key' in answer` turns on how the handler left the field
 * out, not on what a client receives. `.wiki/pitfalls/tests-that-cannot-fail.md` has the rule.
 *
 * Only an `in` test that is the value `expect()` gets counts: through brackets, a type cast, `!`,
 * `||`, the right side of `&&`, and the body of an arrow function passed to a call, as in
 * `list.some((c) => 'x' in c)`. An `in` that narrows a type before a value check does not, and
 * neither does `'route' in app.caller.x`, which asks whether a route exists.
 */

/** The `in` tests that decide the value `node` holds. */
function keyTestsOf(node: Node | undefined): Node[] {
  if (!node) return [];
  switch (node.type) {
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
      return keyTestsOf(node.expression);
    case 'UnaryExpression':
      return node['operator'] === '!' ? keyTestsOf(node['argument'] as Node) : [];
    // The left side of `&&` only guards the right one, which gives the value.
    case 'LogicalExpression':
      return node['operator'] === '&&'
        ? keyTestsOf(node['right'] as Node)
        : [...keyTestsOf(node.left), ...keyTestsOf(node['right'] as Node)];
    case 'BinaryExpression':
      return node['operator'] === 'in' ? [node] : [];
    case 'CallExpression':
      return (node.arguments as Node[]).flatMap((argument) =>
        argument.type === 'ArrowFunctionExpression' && argument.expression === true
          ? keyTestsOf(argument.body)
          : []
      );
    default:
      return [];
  }
}

/** Whether the `in` test asks the router whether it has a route: `'x' in app.caller.tab`. */
const asksTheRouter = (test: Node) => dottedName(test['right']).startsWith('app.caller');

/** The line of each `expect()` whose value is an `in` test, and of each that asks the router. */
function keyAssertions(file: SourceFile): { answers: number[]; routes: number[] } {
  const answers: number[] = [];
  const routes: number[] = [];
  for (const node of file.nodes()) {
    if (node.type !== 'CallExpression' || dottedName(node.callee) !== 'expect') continue;
    for (const test of keyTestsOf((node.arguments as Node[])[0])) {
      (asksTheRouter(test) ? routes : answers).push(file.lineOf(test.start));
    }
  }
  return { answers, routes };
}

describe('server-integration cases assert a value, not a key', () => {
  it("finds no `expect('key' in answer)` under tests/integration", () => {
    const offenders = readSources('tests/integration').flatMap((file) =>
      keyAssertions(file).answers.map((line) => `${file.name}:${line}`)
    );
    expect(offenders).toEqual([]);
  });

  it('the control: the matcher finds the route check in tabs.test.ts and the unit suites', () => {
    const tabs = readSources('tests/integration/routers', /^tabs\.integration\.test\.ts$/);
    expect(tabs.map((file) => keyAssertions(file).routes.length)).toEqual([1]);
    // A unit test tests plain objects, with no transport, so `'key' in` is right there.
    const unit = testFiles('unit').flatMap((file) => keyAssertions(file).answers);
    expect(unit.length).toBeGreaterThan(3);
  });

  it('the check catches a key test in an assertion and skips a guard, a comment and a route', () => {
    const planted = sampleSource(
      'tests/integration/x.test.ts',
      [
        "expect('result' in tab).toBe(false);",
        "expect(!('result' in (await read()))).toBe(true);",
        "expect(list.some((c: object) => 'schema' in c || 'partitions' in c)).toBe(false);",
        "// expect('result' in tab).toBe(false);",
        'expect(tab.result).toBeUndefined();',
        "if (!('providerId' in page)) throw new Error('not a page');",
        "expect('addJSONViewer' in app.caller.tab).toBe(false);",
        "expect(page && 'providerId' in page ? page.providerId : null).toBe('postgresql');",
        "expect(('result' in tab) as boolean).toBe(false);",
        "expect(tab.result && 'operationId' in tab.result && tab.result.operationId).toBe('op');",
        "expect(tab && 'result' in tab).toBe(false);"
      ].join('\n')
    );
    expect(keyAssertions(planted)).toEqual({ answers: [1, 2, 3, 3, 9, 11], routes: [7] });
  });
});

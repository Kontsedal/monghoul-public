import { describe, expect, it } from 'bun:test';
import {
  dottedName,
  type Node,
  readSources,
  type SourceFile,
  sampleSource
} from '@tests/helpers/sourceCode';

/**
 * A server-integration case asserts that a field is absent by its value, never by its key. The
 * suite calls the routes through tRPC's direct caller, which keeps a key whose value is
 * `undefined`, and so does an event payload before the event stream sends it. Under `bun test`,
 * `expect({ a: undefined }).not.toHaveProperty('a')` fails, while a client over HTTP gets no `a`.
 * So a key check turns on how the handler left the field out, not on what a client receives.
 * `.wiki/pitfalls/tests-that-cannot-fail.md` has the rule, and `integrationKeyPresence.unit.test.ts`
 * holds the same rule for `'key' in answer`.
 *
 * The check finds `expect(x).not.toHaveProperty(…)`, `expect(Object.keys(x)).not.toContain(…)`,
 * and an `expect()` of `Object.hasOwn(x, …)` or `x.hasOwnProperty(…)`. It skips one whose `x`
 * came through JSON, where an `undefined` value cannot survive: a call of `JSON.parse`, of
 * `callTool` (the MCP helper parses the tool's text), or a read of the store through
 * `app.sqlite` or `app.db`. It follows `x` back through a member, a method call such as
 * `.find()`, `??`, `await` and a cast, to a local `const` or a local function whose body makes
 * such a call. A local function counts when any call in its body is one: the check reads no
 * data flow inside it.
 */

/** A call that gives a value through JSON, or a row of the store. */
const readsJson = (name: string) =>
  name === 'JSON.parse' ||
  name === 'callTool' ||
  name.startsWith('app.sqlite.') ||
  name.startsWith('app.db.');

const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);
/** The nodes a `const` or a `function` declared in is visible in. */
const SCOPES = new Set([
  'Program',
  'BlockStatement',
  'StaticBlock',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'SwitchStatement',
  ...FUNCTIONS
]);

/** The child nodes of a node. */
function childrenOf(node: Node): Node[] {
  const found: Node[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item && typeof item === 'object' && typeof (item as Node).type === 'string') {
        found.push(item as Node);
      }
    }
  }
  return found;
}

/**
 * Each `const name = …` and `function name` visible at the position `at`: the init, or the
 * function. A declaration in another function's body is not visible there.
 */
function declarationsOf(file: SourceFile, name: string, at: number): Node[] {
  const found: Node[] = [];
  const visit = (node: Node, scope: Node) => {
    const visible = scope.start <= at && at < scope.end;
    if (visible && node.type === 'VariableDeclarator' && node.id?.name === name && node.init) {
      found.push(node.init as Node);
    } else if (visible && node.type === 'FunctionDeclaration' && node.id?.name === name) {
      found.push(node);
    }
    const inner = SCOPES.has(node.type) ? node : scope;
    for (const child of childrenOf(node)) visit(child, inner);
  };
  visit(file.program, file.program);
  return found;
}

/** Whether a function's body calls something that reads JSON. */
function bodyReadsJson(fn: Node): boolean {
  const stack: Node[] = [fn.body as Node];
  while (stack.length > 0) {
    const node = stack.pop() as Node;
    if (node.type === 'CallExpression' && readsJson(callName(node))) return true;
    stack.push(...childrenOf(node));
  }
  return false;
}

/** The dotted name of a call: `a.b.c`, and the start of a chain such as `app.sqlite.query(…).get()`. */
function callName(call: Node): string {
  let callee = call.callee as Node;
  while (callee.type === 'MemberExpression' && (callee.object as Node).type === 'CallExpression') {
    callee = (callee.object as Node).callee as Node;
  }
  return dottedName(callee);
}

/** Whether the value of `node` came through JSON, so a key in it cannot hold `undefined`. */
function cameThroughJson(file: SourceFile, node: Node | undefined, depth = 0): boolean {
  if (!node || depth > 12) return false;
  const next = (each: Node | undefined) => cameThroughJson(file, each, depth + 1);
  switch (node.type) {
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
    case 'ChainExpression':
      return next(node.expression);
    case 'AwaitExpression':
      return next(node['argument'] as Node);
    // `x ?? {}`: the fallback is a literal of the test's own.
    case 'LogicalExpression':
      return next(node.left);
    case 'MemberExpression':
      return next(node.object);
    case 'CallExpression': {
      if (readsJson(callName(node))) return true;
      const callee = node.callee as Node;
      // A method of a value, such as `rows.find(…)`, gives a part of that value.
      if (callee.type === 'MemberExpression') return next(callee.object);
      if (callee.type !== 'Identifier') return false;
      const declared = declarationsOf(file, callee.name as string, callee.start);
      return (
        declared.length > 0 &&
        declared.every((each) => (FUNCTIONS.has(each.type) ? bodyReadsJson(each) : next(each)))
      );
    }
    case 'Identifier': {
      const declared = declarationsOf(file, node.name as string, node.start);
      return declared.length > 0 && declared.every((each) => next(each));
    }
    default:
      return false;
  }
}

/** A node through brackets, casts and `!`. */
function unwrapped(node: Node | undefined): Node | undefined {
  while (
    node &&
    (node.type === 'ParenthesizedExpression' ||
      node.type === 'TSAsExpression' ||
      node.type === 'TSNonNullExpression')
  ) {
    node = node.expression as Node;
  }
  return node;
}

/** The object whose own key `Object.hasOwn(x, k)` or `x.hasOwnProperty(k)` asks about. */
function hasOwnSubject(node: Node | undefined): Node | undefined {
  const call = unwrapped(node);
  if (call?.type !== 'CallExpression') return undefined;
  const name = dottedName(call.callee);
  if (name === 'Object.hasOwn' || name === 'Object.prototype.hasOwnProperty.call') {
    return (call.arguments as Node[])[0];
  }
  const callee = call.callee as Node;
  return callee.type === 'MemberExpression' && (callee.property as Node).name === 'hasOwnProperty'
    ? (callee.object as Node)
    : undefined;
}

/**
 * The object of each key assertion, with its line: `expect(x).not.toHaveProperty(k)`,
 * `expect(Object.keys(x)).not.toContain(k)`, and an `expect()` of a `hasOwn` test of `x`.
 */
function keyAssertions(file: SourceFile): Array<{ line: number; subject: Node }> {
  const found: Array<{ line: number; subject: Node }> = [];
  for (const node of file.nodes()) {
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') continue;
    const matcher = (node.callee.property as Node).name;
    let target = node.callee.object as Node;
    const negated = target.type === 'MemberExpression' && (target.property as Node).name === 'not';
    if (negated) target = target.object as Node;
    if (target.type !== 'CallExpression' || dottedName(target.callee) !== 'expect') continue;
    const value = (target.arguments as Node[])[0];
    const keys = unwrapped(value);
    const subject =
      negated && matcher === 'toHaveProperty'
        ? value
        : negated &&
            matcher === 'toContain' &&
            keys?.type === 'CallExpression' &&
            dottedName(keys.callee) === 'Object.keys'
          ? (keys.arguments as Node[])[0]
          : hasOwnSubject(value);
    if (subject) found.push({ line: file.lineOf(node.start), subject });
  }
  return found;
}

/** The lines of each key assertion, split by whether its object came through JSON. */
function absenceChecks(file: SourceFile): { direct: number[]; throughJson: number[] } {
  const direct: number[] = [];
  const throughJson: number[] = [];
  for (const { line, subject } of keyAssertions(file)) {
    (cameThroughJson(file, subject) ? throughJson : direct).push(line);
  }
  return { direct, throughJson };
}

describe('server-integration cases assert an absent field by its value, not its key', () => {
  it('finds no key assertion on a direct answer under tests/integration', () => {
    const offenders = readSources('tests/integration').flatMap((file) =>
      absenceChecks(file).direct.map((line) => `${file.name}:${line}`)
    );
    expect(offenders).toEqual([]);
  });

  it('the control: the matcher finds the checks on stored rows and MCP answers, and skips them', () => {
    const count = (dir: string, pattern: RegExp) =>
      readSources(dir, pattern).map((file) => absenceChecks(file).throughJson.length);
    // Ten checks read the stored tab through `dataOf` and `storedResultOf`.
    expect(count('tests/integration/routers', /^providerTabRuns\.integration\.test\.ts$/)).toEqual([
      10
    ]);
    // Two read the SSH column through `app.db`; two read MCP answers through `callTool`.
    expect(
      count('tests/integration/providers', /^profileHostKeys\.integration\.test\.ts$/)
    ).toEqual([2]);
    expect(count('tests/integration/providers/redis', /^redisMcp\.integration\.test\.ts$/)).toEqual(
      [2]
    );
    // One reads an MCP answer through a local `json()`, which parses the tool's text.
    expect(count('tests/integration/mcp', /^dataTools\.integration\.test\.ts$/)).toEqual([1]);
  });

  it('the check catches a key assertion on a direct answer, and skips one through JSON and a comment', () => {
    const planted = sampleSource(
      'tests/integration/x.test.ts',
      [
        'const answer = await app.caller.tab.get({ id });',
        "expect(answer).not.toHaveProperty('result');",
        "expect(Object.keys(answer.panels)).not.toContain('right');",
        "expect(Object.hasOwn(answer, 'v')).toBe(false);",
        "expect(answer.hasOwnProperty('v')).toBe(false);",
        "expect(answer.columns.find((c) => c.name === 'a')).not.toHaveProperty('x');",
        "// expect(answer).not.toHaveProperty('result');",
        'const dataOf = (id: string) => JSON.parse(app.sqlite.query(SQL).get(id).data);',
        "expect(dataOf(id)).not.toHaveProperty('execution');",
        "const listed = await callTool(mcp, 'resource_list', {});",
        "expect(listed.json).not.toHaveProperty('own');",
        "expect((await callTool(mcp, 'x')).json.extra ?? {}).not.toHaveProperty('info');",
        "expect(Object.keys(JSON.parse(text))).not.toContain('secrets');",
        'expect(answer.result).toBeUndefined();',
        "expect(answer).toHaveProperty('result');",
        "expect(Object.keys(answer)).toEqual(['a']);",
        'const answer2 = await app.workspaceRepo.getTab(id);',
        "expect(answer2).not.toHaveProperty('favoriteId');",
        "async function settled() { let done = {}; done = (await callTool(mcp, 'x')).json; return done; }",
        'const done = await settled();',
        "expect(done['review']).not.toHaveProperty('executedDigest');"
      ].join('\n')
    );
    expect(absenceChecks(planted)).toEqual({
      direct: [2, 3, 4, 5, 6, 18],
      throughJson: [9, 11, 12, 13, 21]
    });
  });
});

import { describe, expect, it } from 'bun:test';
import { longFunctions, problemsOf } from '../function-size-lint';

/** The function length lint (`bun run lint:functionsize`): what counts as a line, and the names. */

const lines = (count: number, text: string) => Array.from({ length: count }, () => text).join('\n');

describe('what counts as a line of code', () => {
  it('counts each line of JSX, its text and its attributes', () => {
    const text = `function View() {\n  return (\n    <p\n      id="a"\n    >\n${lines(5, '      words')}\n    </p>\n  );\n}`;
    expect(longFunctions('x.tsx', text, 5)).toEqual([
      { file: 'x.tsx', name: 'View', line: 1, lines: 13 }
    ]);
  });

  it('counts the lines of a template text', () => {
    const text = `const f = () => \`\n${lines(4, 'SELECT 1')}\n\`;`;
    expect(longFunctions('x.ts', text, 5)[0]?.lines).toBe(6);
  });

  it('skips blank lines and lines that hold only a comment, not code beside a comment', () => {
    const text = `function f() {\n\n  // one\n  /*\n   * two\n   */\n  g(); // three\n}`;
    expect(longFunctions('x.ts', text, 2)[0]?.lines).toBe(3);
    expect(longFunctions('x.ts', text, 3)).toEqual([]);
  });

  it('starts at the function, not at the comment above it', () => {
    const text = `/**\n * A note.\n */\nfunction f() {\n  g();\n}`;
    expect(longFunctions('x.ts', text, 2)).toEqual([
      { file: 'x.ts', name: 'f', line: 4, lines: 3 }
    ]);
  });
});

describe('the name of a function', () => {
  const body = '{\n  g();\n}';
  const nameOf = (text: string) => longFunctions('x.ts', text, 2).map((each) => each.name);

  it('comes from the function, its variable, its key or the call that wraps it', () => {
    expect(nameOf(`function a() ${body}`)).toEqual(['a']);
    expect(nameOf(`const b = () => ${body};`)).toEqual(['b']);
    expect(nameOf(`const c = memo(() => ${body});`)).toEqual(['c']);
    expect(nameOf(`const o = { d() ${body} };`)).toEqual(['d']);
    expect(nameOf(`class K { e() ${body} }`)).toEqual(['e']);
  });

  it('is not taken from the function around it', () => {
    expect(nameOf('function a() {\n  g(() => {\n    h();\n  });\n}')).toEqual(['a', '(anonymous)']);
  });
});

describe('the report', () => {
  const long = { file: 'src/x.ts', name: 'f', line: 3, lines: 301 };

  it('names each long function that is not exempt', () => {
    expect(problemsOf([long], {})).toEqual(['src/x.ts:3  f: 301 lines']);
    expect(problemsOf([long], { 'src/x.ts#f': 'data' })).toEqual([]);
  });

  it('reports an exemption that matches no long function', () => {
    expect(problemsOf([], { 'src/x.ts#f': 'data' })).toHaveLength(1);
  });
});

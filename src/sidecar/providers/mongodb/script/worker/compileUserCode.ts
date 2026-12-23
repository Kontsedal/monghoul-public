import vm from 'node:vm';

/** The user's query as an async IIFE; every execution path compiles through here. */
export interface CompiledUserCode {
  /** The compiled script. Running it yields a promise that resolves to the query's value. */
  script: vm.Script;
  /** One expression, whose value is the query's; else a statement body that needs `return`. */
  isExpression: boolean;
  /** The expression-mode source; never rerun it to explain, which repeats side effects. */
  expressionSource?: string;
}

/** `${code}` on its own line, so a trailing `//` comment cannot swallow the braces. */
const wrapAsExpression = (source: string): string =>
  `(async () => { return await (\n${source}\n) })()`;

const wrapAsStatements = (source: string): string => `(async () => {\n${source}\n})()`;

/** `vm.compileFunction` parses eagerly; Bun's `vm.Script` compiles lazily and accepts anything. */
function parses(source: string): boolean {
  try {
    vm.compileFunction(source);
    return true;
  } catch {
    return false;
  }
}

/** True when `text` is nothing but whitespace and comments — no code in it at all. */
function isTrivia(text: string): boolean {
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const newline = text.indexOf('\n', i);
      if (newline === -1) return true;
      i = newline + 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) return false;
      i = end + 2;
      continue;
    }
    return false;
  }
  return true;
}

/**
 * Two probes. The array literal decides, since its bracket cannot close one the user left open
 * (`deleteMany(` would run as `deleteMany()`); the parenthesised form is what runs.
 */
function parsesAsSingleExpression(source: string): boolean {
  // The array probe is async as well, or a query that opens with `await` would be rejected.
  return parses(`(async () => [\n${source}\n][0])()`) && parses(wrapAsExpression(source));
}

/** The source to put in the expression wrap, or undefined if the code is not one expression. */
function singleExpressionSource(code: string): string | undefined {
  if (parsesAsSingleExpression(code)) return code;

  // A trailing `;` is dropped only when nothing but whitespace and comments follows.
  const lastSemicolon = code.lastIndexOf(';');
  if (lastSemicolon !== -1 && isTrivia(code.slice(lastSemicolon + 1))) {
    const stripped = code.slice(0, lastSemicolon) + code.slice(lastSemicolon + 1);
    if (parsesAsSingleExpression(stripped)) return stripped;
  }
  return undefined;
}

/**
 * Expression mode first, else statement mode, so two lines of writes both run. Statement mode
 * without `return` yields `undefined`.
 */
export function compileUserCode(code: string): CompiledUserCode {
  const expressionSource = singleExpressionSource(code);
  if (expressionSource !== undefined) {
    return {
      script: new vm.Script(wrapAsExpression(expressionSource)),
      isExpression: true,
      expressionSource
    };
  }

  const statements = wrapAsStatements(code);
  // Parse for real, so a syntax error is reported as itself.
  vm.compileFunction(statements);
  return { script: new vm.Script(statements), isExpression: false };
}

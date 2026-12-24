let prettierModule: typeof import('prettier/standalone') | null = null;
let babelPlugin: import('prettier').Plugin | null = null;
let estreePlugin: import('prettier').Plugin | null = null;

/**
 * Lazy-loads Prettier and formats JavaScript/TypeScript code.
 * First call incurs a one-time import cost; subsequent calls are instant.
 * `printWidth` is the editor's 100 by default; a narrow read-only pane gives its own.
 */
export async function formatCode(code: string, printWidth = 100): Promise<string> {
  if (!prettierModule) {
    const [prettier, babel, estree] = await Promise.all([
      import('prettier/standalone'),
      import('prettier/plugins/babel'),
      import('prettier/plugins/estree')
    ]);
    prettierModule = prettier;
    babelPlugin = babel;
    estreePlugin = estree;
  }

  let formatted = await prettierModule.format(code, {
    parser: 'babel',
    plugins: [babelPlugin!, estreePlugin!],
    // Match Biome config from biome.json
    singleQuote: true,
    trailingComma: 'none',
    semi: true,
    tabWidth: 2,
    printWidth,
    bracketSpacing: true,
    arrowParens: 'always'
  });

  // Prettier adds a trailing newline — strip it for editor use
  formatted = formatted.replace(/\n$/, '');

  return breakMethodChains(formatted);
}

/**
 * Break long method chains (3+ chained `.method()` calls) onto separate lines.
 * Prettier collapses chains that fit within printWidth, but MongoDB queries
 * are more readable with each chained method on its own line.
 */
function breakMethodChains(code: string): string {
  const lines = code.split('\n');
  const result: string[] = [];

  for (const line of lines) {
    const indent = line.match(/^(\s*)/)?.[1] ?? '';
    const trimmed = line.slice(indent.length);

    // Find chain break points: position of '.' after ')' at depth 0
    const breakPoints: number[] = [];
    let depth = 0;
    let inString: string | null = null;

    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];

      if (inString) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === inString) inString = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        inString = ch;
        continue;
      }

      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth--;

      if (depth === 0 && ch === ')' && i + 1 < trimmed.length && trimmed[i + 1] === '.') {
        breakPoints.push(i + 1);
      }
    }

    // Need 3+ chain segments (2+ break points) to be worth breaking
    if (breakPoints.length < 2) {
      result.push(line);
      continue;
    }

    // Split at break points
    const parts: string[] = [];
    let prev = 0;
    for (const bp of breakPoints) {
      parts.push(trimmed.slice(prev, bp));
      prev = bp;
    }
    parts.push(trimmed.slice(prev));

    // First part keeps original indent, continuation lines get indent + 2
    result.push(indent + parts[0]);
    const chainIndent = `${indent}  `;
    for (let i = 1; i < parts.length; i++) {
      result.push(chainIndent + parts[i]);
    }
  }

  return result.join('\n');
}

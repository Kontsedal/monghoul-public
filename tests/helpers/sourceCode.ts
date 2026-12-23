import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseSync } from 'vite';
import { REPO_ROOT } from './repoRoot';

/**
 * Parsed source, for the tests that hold a structural rule over the code: one writer of a table,
 * one owner of a codec, no import across a boundary. The parser is the one Vite ships (oxc), so
 * the server suite under `bun test` and the client suite under Vitest read code the same way.
 *
 * A rule matches on what runs. A comment never counts. A string counts only where the rule is
 * about one, such as a table name in raw SQL (`code`), and never where it is about a name in the
 * code (`bare`). Positions and line breaks survive the blanking, so a hit keeps its line.
 */

/** A call or a construction in a file. */
export interface CallSite {
  name: string;
  callee: Node;
  args: Node[];
  line: number;
}

/** One import of a module: static, re-export, or a dynamic `import()` of a literal. */
export interface ImportOf {
  specifier: string;
  /** `import type` or `export type`: erased from the build. */
  typeOnly: boolean;
  /** A static import or re-export, an `import()`, or a `require()`. */
  kind: 'static' | 'import' | 'require';
  /** The value names taken: `default`, `*`, or each named import. */
  names: string[];
}

/** A node of the parse (ESTree, as oxc gives it). */
export interface Node {
  type: string;
  start: number;
  end: number;
  // The fields the rules read, by their ESTree names; a node of another type leaves them out.
  arguments?: any;
  attributes?: any;
  body?: any;
  callee?: any;
  computed?: any;
  declaration?: any;
  declarations?: any;
  expression?: any;
  expressions?: any;
  exportKind?: any;
  id?: any;
  importKind?: any;
  imported?: any;
  init?: any;
  key?: any;
  left?: any;
  local?: any;
  name?: any;
  openingElement?: any;
  object?: any;
  properties?: any;
  property?: any;
  quasis?: any;
  source?: any;
  specifiers?: any;
  typeAnnotation?: any;
  value?: any;
  [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

/** Every node under `node`, depth first. */
function* nodesOf(node: Node): Generator<Node> {
  yield node;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) yield* nodesOf(item);
    } else if (isNode(value)) {
      yield* nodesOf(value);
    }
  }
}

/** `text` with each range replaced by spaces, line breaks kept. */
function blank(text: string, ranges: Array<[number, number]>): string {
  const chars = text.split('');
  for (const [start, end] of ranges) {
    for (let i = start; i < end; i++) if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
  }
  return chars.join('');
}

/** The dotted name of an expression: `a.b.c`, `this.x`, `?` for a part with no name. */
export function dottedName(node: unknown): string {
  if (!isNode(node)) return '?';
  switch (node.type) {
    case 'Identifier':
      return node.name as string;
    case 'ThisExpression':
      return 'this';
    case 'Super':
      return 'super';
    case 'ChainExpression':
    case 'TSNonNullExpression':
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
      return dottedName(node.expression);
    case 'MemberExpression': {
      const property = node.property as Node;
      const name =
        node.computed === true
          ? property.type === 'Literal'
            ? String(property.value)
            : '?'
          : (property.name as string);
      return `${dottedName(node.object)}.${name}`;
    }
    default:
      return '?';
  }
}

/** A source file, its parse made once on first use. */
export class SourceFile {
  #program: Node | undefined;
  #comments: Array<{ start: number; end: number }> = [];
  #code: string | undefined;
  #bare: string | undefined;
  #lineStarts: number[] | undefined;

  /** The path from the repository root, with `/`. */
  readonly name: string;
  /** The file's text. */
  readonly text: string;

  constructor(name: string, text: string) {
    this.name = name;
    this.text = text;
  }

  /** The parse; a parse error throws with the file's name, so a broken file cannot hide a hit. */
  get program(): Node {
    return this.#parse().program;
  }

  #parse(): { program: Node; comments: Array<{ start: number; end: number }> } {
    if (this.#program === undefined) {
      const lang = this.name.endsWith('.tsx') ? 'x.tsx' : 'x.ts';
      const parsed = parseSync(lang, this.text);
      if (parsed.errors.length > 0) {
        throw new Error(`${this.name} does not parse: ${parsed.errors[0]?.message}`);
      }
      this.#program = parsed.program as unknown as Node;
      this.#comments = parsed.comments;
    }
    return { program: this.#program, comments: this.#comments };
  }

  #commentRanges(): Array<[number, number]> {
    return this.#parse().comments.map((comment) => [comment.start, comment.end]);
  }

  /** Every node of the file, depth first. */
  nodes(): Generator<Node> {
    return nodesOf(this.program);
  }

  /** The text with each comment blanked: what runs, its strings included. */
  get code(): string {
    if (this.#code === undefined) {
      this.#code = blank(this.text, this.#commentRanges());
    }
    return this.#code;
  }

  /** The text with each comment and the inside of each string, template and JSX text blanked. */
  get bare(): string {
    if (this.#bare === undefined) {
      const ranges = this.#commentRanges();
      for (const node of this.nodes()) {
        if (node.type === 'Literal' && typeof node.value === 'string') {
          ranges.push([node.start + 1, node.end - 1]);
        } else if (node.type === 'TemplateElement' || node.type === 'JSXText') {
          ranges.push([node.start, node.end]);
        }
      }
      this.#bare = blank(this.text, ranges);
    }
    return this.#bare;
  }

  /**
   * Every module the file imports or re-exports, each `import()` and each `require()` of a
   * literal. `names` holds the value names it takes: `default`, `*` for a namespace, a whole
   * re-export or a dynamic load, and each named import that is not `type`.
   */
  get imports(): ImportOf[] {
    const found: ImportOf[] = [];
    const literal = (node: Node | undefined): string => {
      if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
      if (node?.type === 'TemplateLiteral' && (node.expressions as Node[]).length === 0) {
        return (
          ((node.quasis as Node[])[0]?.value as { cooked?: string } | undefined)?.cooked ?? '?'
        );
      }
      return '?';
    };
    for (const node of this.nodes()) {
      const source = node.source as Node | null | undefined;
      if (
        (node.type === 'ImportDeclaration' ||
          node.type === 'ExportNamedDeclaration' ||
          node.type === 'ExportAllDeclaration') &&
        source
      ) {
        const typeOnly = node.importKind === 'type' || node.exportKind === 'type';
        const names =
          node.type === 'ExportAllDeclaration'
            ? ['*']
            : ((node.specifiers as Node[]) ?? []).flatMap((each) => {
                if (each.importKind === 'type' || each.exportKind === 'type') return [];
                if (each.type === 'ImportDefaultSpecifier') return ['default'];
                if (each.type === 'ImportNamespaceSpecifier') return ['*'];
                const name = (each.type === 'ImportSpecifier' ? each.imported : each.local) as Node;
                return [String(name.name ?? name.value)];
              });
        found.push({
          specifier: source.value as string,
          typeOnly,
          kind: 'static',
          names: typeOnly ? [] : names
        });
      } else if (node.type === 'ImportExpression' && source) {
        found.push({ specifier: literal(source), typeOnly: false, kind: 'import', names: ['*'] });
      } else if (
        node.type === 'CallExpression' &&
        dottedName(node.callee) === 'require' &&
        (node.arguments as Node[]).length === 1
      ) {
        const specifier = literal((node.arguments as Node[])[0]);
        found.push({ specifier, typeOnly: false, kind: 'require', names: ['*'] });
      }
    }
    return found;
  }

  /**
   * Each call and construction: the dotted name of its callee (`a.b.c`, `new X` for a
   * construction), the callee and argument nodes, and the call's line.
   */
  callSites(): CallSite[] {
    const found: CallSite[] = [];
    for (const node of this.nodes()) {
      if (node.type !== 'CallExpression' && node.type !== 'NewExpression') continue;
      const name = dottedName(node.callee);
      found.push({
        name: node.type === 'NewExpression' ? `new ${name}` : name,
        callee: node.callee as Node,
        args: node.arguments as Node[],
        line: this.lineOf(node.start)
      });
    }
    return found;
  }

  /** The dotted name of each call's callee (`a.b.c`), and `new X` for each construction. */
  get calls(): string[] {
    return this.callSites().map((site) => site.name);
  }

  /** Whether the file calls `name`: a dotted name, or a last segment such as `deleteRows`. */
  callsName(name: string): boolean {
    return this.calls.some((each) => each === name || each.endsWith(`.${name}`));
  }

  /** The source text of a node. */
  textOf(node: { start: number; end: number }): string {
    return this.text.slice(node.start, node.end);
  }

  /**
   * The keys of the object literal that the module-level `const name = {…}` holds, exported or
   * not, in their order. Throws when the file declares no such map, so a rename fails loudly.
   */
  objectKeysOf(name: string): string[] {
    for (const statement of this.program.body as Node[]) {
      const declaration =
        statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
      if (declaration?.type !== 'VariableDeclaration') continue;
      for (const declarator of declaration.declarations as Node[]) {
        if (declarator.id?.name !== name || declarator.init?.type !== 'ObjectExpression') continue;
        return (declarator.init.properties as Node[]).map((property) =>
          String(property.key?.name ?? property.key?.value)
        );
      }
    }
    throw new Error(`${this.name} declares no object ${name}`);
  }

  /** The 1-based line of a position in the text. */
  lineOf(at: number): number {
    if (this.#lineStarts === undefined) {
      this.#lineStarts = [0];
      for (let i = 0; i < this.text.length; i++) {
        if (this.text[i] === '\n') this.#lineStarts.push(i + 1);
      }
    }
    let low = 0;
    let high = this.#lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((this.#lineStarts[middle] ?? 0) <= at) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  }
}

/** A planted sample, for the case that proves a matcher catches a violation. */
export const sampleSource = (name: string, text: string) => new SourceFile(name, text);

/** Read one file by its path from the repository root. */
export function readSource(name: string): SourceFile {
  return new SourceFile(name, readFileSync(join(REPO_ROOT, name), 'utf8'));
}

/**
 * Every tracked test file of one kind, each named by its path from the root. A test sits under
 * `tests/` or in a `__tests__` folder beside its subject, so a rule over a suite reads the suite
 * by the kind in the file name, not by a folder.
 */
export function testFiles(kind: 'unit' | 'integration' | 'client'): SourceFile[] {
  const patterns =
    kind === 'client' ? ['*.client.test.ts', '*.client.test.tsx'] : [`*.${kind}.test.ts`];
  return execFileSync('git', ['ls-files', ...patterns], { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((name) => name !== '' && !name.endsWith('.client.integration.test.ts'))
    .map((name) => new SourceFile(name, readFileSync(join(REPO_ROOT, name), 'utf8')));
}

/**
 * Every `.ts` and `.tsx` file under `dir` (a path from the repository root), each named by its
 * path from the root. `.d.ts` files are left out, and so is every `__tests__` folder: a rule
 * over the source must not read the tests beside it.
 */
export function readSources(dir: string, pattern: RegExp = /(?<!\.d)\.tsx?$/): SourceFile[] {
  const walk = (folder: string): string[] =>
    readdirSync(folder).flatMap((entry) => {
      const path = join(folder, entry);
      if (statSync(path).isDirectory()) return entry === '__tests__' ? [] : walk(path);
      return pattern.test(entry) ? [path] : [];
    });
  return walk(join(REPO_ROOT, dir)).map(
    (path) =>
      new SourceFile(relative(REPO_ROOT, path).replaceAll('\\', '/'), readFileSync(path, 'utf8'))
  );
}

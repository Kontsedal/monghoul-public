import { posix } from 'node:path';
import { parseSync } from 'vite';

/**
 * The module specifiers of a file, where they resolve, and how to write one again after a move.
 * A specifier keeps its style: a relative path stays relative and an alias stays an alias.
 */

/** The path aliases of `tsconfig.web.json`, each with the folder it names. */
export const ALIASES: Record<string, string> = {
  '@renderer/': 'src/renderer/',
  '@sidecar/': 'src/sidecar/',
  '@shared/': 'src/shared/',
  '@tests/': 'tests/'
};

/** The extensions a specifier may leave out, in the order the resolver tries them. */
const EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json'];

export const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** One specifier in a file: the range of the text between its quotes. */
export interface Specifier {
  start: number;
  end: number;
  value: string;
  kind: 'import' | 'call' | 'type' | 'reference' | 'url' | 'climb';
}

/** The files and folders of one state of the tree, each from the repo root with `/`. */
export interface World {
  files: ReadonlySet<string>;
  folders: ReadonlySet<string>;
}

export function worldOf(files: Iterable<string>): World {
  const set = new Set(files);
  const folders = new Set<string>();
  for (const file of set) {
    for (let at = file.lastIndexOf('/'); at > 0; at = file.lastIndexOf('/', at - 1)) {
      const folder = file.slice(0, at);
      if (folders.has(folder)) break;
      folders.add(folder);
    }
  }
  return { files: set, folders };
}

/** Where a specifier resolves, and the part of the path the specifier leaves out. */
export interface Target {
  path: string;
  form: 'exact' | 'extension' | 'index' | 'folder';
  /** `relative`, or the alias it starts with. */
  style: string;
  /** A Vite query such as `?raw`, kept as it is. */
  query: string;
}

/** The calls whose first argument names a module. */
const MODULE_CALLS = new Set([
  'require',
  'require.resolve',
  'vi.mock',
  'vi.doMock',
  'vi.unmock',
  'vi.doUnmock',
  'vi.importActual',
  'vi.importMock',
  'mock.module',
  'jest.mock'
]);

/** A node of the parse (ESTree, as oxc gives it), with the fields this file reads. */
export interface Node {
  type: string;
  start: number;
  end: number;
  /** `literal` is what a `typeof import()` type argument holds. */
  argument?: Node & { literal?: Node };
  arguments?: Node[];
  body?: unknown;
  callee?: Node;
  computed?: boolean;
  expressions?: Node[];
  name?: unknown;
  object?: Node;
  property?: Node;
  quasis?: Node[];
  source?: Node;
  specifiers?: Node[];
  value?: unknown;
  [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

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

function dottedName(node: Node | undefined): string {
  if (!node) return '?';
  if (node.type === 'Identifier') return node.name as string;
  if (node.type === 'MemberExpression' && !node.computed) {
    return `${dottedName(node.object)}.${node.property!.name}`;
  }
  return '?';
}

/** `import.meta.url`, `import.meta.dir` or `import.meta.dirname`, by its last name. */
function importMetaField(node: Node | undefined): string | undefined {
  if (node?.type !== 'MemberExpression' || node.computed) return undefined;
  return node.object?.type === 'MetaProperty' ? (node.property!.name as string) : undefined;
}

/** The text range of a string literal, or of a template with no `${}`, between its quotes. */
function stringOf(node: Node | undefined): Specifier | undefined {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return { start: node.start + 1, end: node.end - 1, value: node.value, kind: 'import' };
  }
  if (node?.type === 'TemplateLiteral' && node.expressions!.length === 0) {
    const value = (node.quasis![0]?.value as { cooked?: unknown } | undefined)?.cooked;
    if (typeof value === 'string') {
      return { start: node.start + 1, end: node.end - 1, value, kind: 'import' };
    }
  }
  return undefined;
}

const languageOf = (name: string) =>
  name.endsWith('.tsx')
    ? 'x.tsx'
    : name.endsWith('.jsx')
      ? 'x.jsx'
      : /\.[mc]?js$/.test(name)
        ? 'x.js'
        : 'x.ts';

/** Parse a code file; a parse error throws with the file's name. */
export function parseCode(name: string, text: string): { program: Node; comments: Node[] } {
  const parsed = parseSync(languageOf(name), text);
  if (parsed.errors.length > 0) {
    throw new Error(`${name} does not parse: ${parsed.errors[0]?.message}`);
  }
  return { program: parsed.program as unknown as Node, comments: parsed.comments as Node[] };
}

/**
 * Every specifier of a code file: a static import or export, `import()`, `require`, a mock call,
 * `typeof import()`, `/// <reference path>`, `new URL('./x', import.meta.url)`, and a climb such as
 * `join(import.meta.dir, '../x')` with one relative string.
 */
export function findSpecifiers(name: string, text: string): Specifier[] {
  const { program, comments } = parseCode(name, text);
  const found: Specifier[] = [];
  const add = (node: Node | undefined, kind: Specifier['kind']) => {
    const range = stringOf(node);
    if (range) found.push({ ...range, kind });
  };
  for (const node of nodesOf(program)) {
    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration':
      case 'ImportExpression':
        add(node.source, 'import');
        break;
      case 'TSImportType':
        add(node.source ?? node.argument?.literal, 'type');
        break;
      case 'CallExpression': {
        const callee = dottedName(node.callee);
        if (MODULE_CALLS.has(callee)) {
          add(node.arguments![0], 'call');
        } else if (
          /^(path\.)?(join|resolve)$/.test(callee) &&
          node.arguments!.length === 2 &&
          ['dir', 'dirname'].includes(importMetaField(node.arguments![0]) ?? '') &&
          stringOf(node.arguments![1])?.value.startsWith('.')
        ) {
          add(node.arguments![1], 'climb');
        }
        break;
      }
      case 'NewExpression':
        if (
          node.callee?.type === 'Identifier' &&
          node.callee.name === 'URL' &&
          node.arguments!.length === 2 &&
          importMetaField(node.arguments![1]) === 'url' &&
          stringOf(node.arguments![0])?.value.startsWith('.')
        ) {
          add(node.arguments![0], 'url');
        }
        break;
    }
  }
  for (const comment of comments) {
    const match = /^\/\/\/\s*<reference\s+path=(["'])([^"']+)\1/.exec(
      text.slice(comment.start, comment.end)
    );
    if (match?.[2] === undefined) continue;
    const start = comment.start + (match.index ?? 0) + match[0].length - 1 - match[2].length;
    found.push({ start, end: start + match[2].length, value: match[2], kind: 'reference' });
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Where a specifier of `importer` resolves in `world`; nothing for a package. */
export function resolveSpecifier(
  world: World,
  importer: string,
  value: string
): Target | undefined {
  const at = value.indexOf('?');
  const query = at < 0 ? '' : value.slice(at);
  const bare = at < 0 ? value : value.slice(0, at);
  let joined: string;
  let style: string;
  if (bare === '.' || bare === '..' || bare.startsWith('./') || bare.startsWith('../')) {
    joined = posix.normalize(posix.join(posix.dirname(importer), bare));
    style = 'relative';
  } else {
    const alias = Object.keys(ALIASES).find((each) => bare.startsWith(each));
    if (alias === undefined) return undefined;
    joined = (ALIASES[alias] ?? '') + bare.slice(alias.length);
    style = alias;
  }
  joined = joined.replace(/\/$/, '');
  if (joined.startsWith('../')) return undefined;
  if (world.files.has(joined)) return { path: joined, form: 'exact', style, query };
  for (const extension of EXTENSIONS) {
    if (world.files.has(joined + extension)) {
      return { path: joined + extension, form: 'extension', style, query };
    }
  }
  for (const extension of EXTENSIONS) {
    if (world.files.has(`${joined}/index${extension}`)) {
      return { path: `${joined}/index${extension}`, form: 'index', style, query };
    }
  }
  if (joined === '.' || world.folders.has(joined)) {
    return { path: joined, form: 'folder', style, query };
  }
  return undefined;
}

/** The path a specifier of `form` names for a target at `path`: the extension or `index` left out. */
function namedPath(path: string, form: Target['form']): string {
  if (form === 'index') return posix.dirname(path);
  if (form === 'extension') {
    const extension = path.endsWith('.d.ts') ? '.d.ts' : (/\.[^./]+$/.exec(path)?.[0] ?? '');
    return path.slice(0, path.length - extension.length);
  }
  return path;
}

/**
 * The specifier that names `path` from `importer` in the style of `target`. An alias that cannot
 * name the path, because it lies outside every alias folder, gives a relative path and `fellBack`.
 */
export function writeSpecifier(
  target: Target,
  path: string,
  importer: string
): { value: string; fellBack: boolean } {
  const named = namedPath(path, target.form);
  if (target.style !== 'relative') {
    const aliases = [target.style, ...Object.keys(ALIASES).filter((each) => each !== target.style)];
    for (const alias of aliases) {
      const folder = ALIASES[alias] ?? '';
      if (named.startsWith(folder)) {
        return { value: alias + named.slice(folder.length) + target.query, fellBack: false };
      }
    }
  }
  let relative = posix.relative(posix.dirname(importer), named === '.' ? '' : named);
  if (relative === '') relative = '.';
  else if (!relative.startsWith('.')) relative = `./${relative}`;
  return { value: relative + target.query, fellBack: target.style !== 'relative' };
}

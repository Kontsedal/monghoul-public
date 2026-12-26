import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { Parser } from 'acorn';

/**
 * The rule: renderer code never fetches an absolute address. The window's Content Security
 * Policy lets it connect only to the app, Tauri's IPC and the loopback sidecar, so a `fetch` of
 * `https://…` fails in the installed app. A read from the internet belongs in the sidecar, behind
 * a tRPC route, as the release notes and a Markdown preview's remote image are.
 *
 * Two checks read the code's structure: each file is transpiled to JavaScript and parsed.
 *
 * - Each call of `fetch`, `window.fetch` or `globalThis.fetch` has its first argument judged. A
 *   string or template that starts with `http://` or `https://` is a finding, and so is a name
 *   bound in the same file to one. `${getTrpcUrl()}/…` and a parameter passed in are not.
 * - A fetch can hide behind a function passed around, as the release notes' did: a `fetchFn`
 *   given `https://api.github.com/…` by one module and `fetch` by another. So every string or
 *   template in the renderer that starts with an absolute address must be named in `ALLOWED`,
 *   with what it is for. A new one fails until someone says why the window may hold it.
 */

const ROOT = join(REPO_ROOT, 'src/renderer');
const ABSOLUTE = /^https?:\/\//i;

type Node = { type: string; [key: string]: unknown };

function walk(node: unknown, visit: (node: Node) => void): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  const n = node as Node;
  if (typeof n.type === 'string') visit(n);
  for (const value of Object.values(n)) {
    if (value && typeof value === 'object') walk(value, visit);
  }
}

/** The text a literal starts with, or `null` for an expression that is not a literal. */
function literalStart(node: Node | undefined): string | null {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node['value'] === 'string') return node['value'];
  if (node.type === 'TemplateLiteral') {
    const first = (node['quasis'] as Node[])[0];
    return ((first?.['value'] as { cooked?: string })?.cooked ?? '') as string;
  }
  return null;
}

/** The names a fetch goes by: `bridgeFetch` (`platform/bridge.ts`) is `fetch` with the stop check. */
const FETCH_NAMES = new Set(['fetch', 'bridgeFetch']);

/** Whether the callee is a fetch name, as `window.fetch`, `globalThis.fetch` or `(x ?? fetch)` too. */
function isFetch(callee: Node): boolean {
  if (callee.type === 'Identifier') return FETCH_NAMES.has(callee['name'] as string);
  if (callee.type === 'MemberExpression') {
    const property = callee['property'] as Node;
    return property.type === 'Identifier' && property['name'] === 'fetch';
  }
  if (callee.type === 'LogicalExpression') {
    return isFetch(callee['left'] as Node) || isFetch(callee['right'] as Node);
  }
  return false;
}

interface FetchCall {
  file: string;
  /** The first argument's source, cut short. */
  argument: string;
  absolute: boolean;
}

/** Every `fetch` call in `code`, and whether its address is absolute. */
function fetchCalls(file: string, code: string): FetchCall[] {
  const js = new Bun.Transpiler({ loader: file.endsWith('x') ? 'tsx' : 'ts' }).transformSync(code);
  const ast = Parser.parse(js, { ecmaVersion: 'latest', sourceType: 'module' });
  const bound = new Map<string, string>();
  walk(ast, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    const id = node['id'] as Node;
    const start = literalStart(node['init'] as Node | undefined);
    if (id.type === 'Identifier' && start !== null) bound.set(id['name'] as string, start);
  });
  const calls: FetchCall[] = [];
  walk(ast, (node) => {
    if (node.type !== 'CallExpression' || !isFetch(node['callee'] as Node)) return;
    const arg = (node['arguments'] as Node[])[0];
    const start =
      literalStart(arg) ??
      (arg?.type === 'Identifier' ? (bound.get(arg['name'] as string) ?? null) : null);
    const source = arg ? js.slice(arg['start'] as number, arg['end'] as number) : '';
    calls.push({
      file,
      argument: source.slice(0, 80),
      absolute: start !== null && ABSOLUTE.test(start)
    });
  });
  return calls;
}

/**
 * The shipped renderer: `stories/` holds Storybook scenes and `__tests__` holds tests, and the app
 * ships neither.
 */
function rendererFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === 'stories' || name === '__tests__' ? [] : rendererFiles(path);
    }
    return /\.tsx?$/.test(name) && !name.endsWith('.d.ts') ? [path] : [];
  });
}

/** Where an absolute address may appear in renderer code, and why the window never fetches it. */
const ALLOWED: Array<{ file: string; prefix: string; why: string }> = [
  { file: '*', prefix: 'http://www.w3.org/', why: 'the XML namespace of an inline SVG' },
  { file: 'platform/bridge.ts', prefix: 'http://127.0.0.1:', why: 'the sidecar' },
  {
    file: 'features/appMenuDrawer/appMenuDrawer.controller.ts',
    prefix: 'https://github.com/',
    why: 'links the system browser opens'
  },
  {
    file: 'platform/services/platform.ts',
    prefix: 'https://github.com/Kontsedal/monghoul-public/releases/tag/',
    why: 'the download page the system browser opens'
  },
  {
    file: 'features/modals/dataTransfer/fakerMappings.ts',
    prefix: 'http',
    why: 'example values Generate Data shows as text'
  },
  {
    file: 'features/modals/system/connectionModal/connectionModal.helpers.ts',
    prefix: 'http://',
    why: 'a scheme put on a connection string so `URL` can parse it'
  },
  {
    file: 'features/modals/system/connectionModal/sql/sqlFormTexts.ts',
    prefix: 'https://user@host',
    why: 'a field placeholder'
  }
];

/** Every string or template in `code` that starts with an absolute address. */
function absoluteLiterals(file: string, code: string): Array<{ file: string; text: string }> {
  const js = new Bun.Transpiler({ loader: file.endsWith('x') ? 'tsx' : 'ts' }).transformSync(code);
  const found: Array<{ file: string; text: string }> = [];
  walk(Parser.parse(js, { ecmaVersion: 'latest', sourceType: 'module' }), (node) => {
    const start = literalStart(node);
    if (start !== null && ABSOLUTE.test(start)) found.push({ file, text: start.slice(0, 80) });
  });
  return found;
}

const sources = rendererFiles(ROOT).map((path) => ({
  file: relative(ROOT, path).replaceAll('\\', '/'),
  code: readFileSync(path, 'utf8')
}));

const calls = rendererFiles(ROOT).flatMap((path) =>
  fetchCalls(relative(ROOT, path).replaceAll('\\', '/'), readFileSync(path, 'utf8'))
);

describe('the renderer fetches no absolute address', () => {
  it('finds no fetch of an http or https address in the renderer', () => {
    expect(calls.filter((call) => call.absolute)).toEqual([]);
  });

  it('reads real code: it finds the version and channel reads, which ask the sidecar', () => {
    const platform = calls.filter((call) => call.file === 'platform/services/platform.ts');
    expect(platform.length).toBeGreaterThanOrEqual(2);
    expect(platform.every((call) => call.argument.startsWith('`${getTrpcUrl()}'))).toBe(true);
  });

  it('flags a literal, a template and a bound name with an absolute address', () => {
    const fixture = `
      const API = 'https://api.github.com/repos/x/releases';
      export async function a() { return fetch('https://example.com/a.json'); }
      export async function b(host: string) { return window.fetch(\`https://\${host}/b\`); }
      export async function c() { return globalThis.fetch(API); }
      export async function d(url: string) { return fetch(url); }
      export async function e() { return fetch(\`\${base()}/trpc/x\`); }
      export async function f() { return bridgeFetch('https://example.com/f.json'); }
      declare function base(): string;
      declare function bridgeFetch(url: string): Promise<Response>;
    `;
    expect(fetchCalls('fixture.ts', fixture).map((call) => call.absolute)).toEqual([
      true,
      true,
      true,
      false,
      false,
      true
    ]);
  });
});

describe('the renderer names each absolute address it holds', () => {
  const literals = sources.flatMap(({ file, code }) => absoluteLiterals(file, code));
  const allowed = (literal: { file: string; text: string }) =>
    ALLOWED.some(
      (entry) =>
        (entry.file === '*' || entry.file === literal.file) && literal.text.startsWith(entry.prefix)
    );

  it('holds no absolute address that ALLOWED does not name', () => {
    expect(literals.filter((literal) => !allowed(literal))).toEqual([]);
  });

  it('reads real code: it finds the sidecar base and the GitHub links', () => {
    const files = new Set(literals.filter(allowed).map((literal) => literal.file));
    expect(files.has('platform/bridge.ts')).toBe(true);
    expect(files.has('features/appMenuDrawer/appMenuDrawer.controller.ts')).toBe(true);
  });

  it('flags the shape the release notes had: an address handed to a fetch function', () => {
    const fixture = `
      export async function read(fetchFn: (url: string) => Promise<Response>, page: number) {
        return fetchFn(\`https://api.github.com/repos/o/r/releases?page=\${page}\`);
      }
    `;
    const found = absoluteLiterals('platform/releaseNotes.ts', fixture);
    expect(found.map((literal) => [literal.text.slice(0, 22), allowed(literal)])).toEqual([
      ['https://api.github.com', false]
    ]);
  });
});

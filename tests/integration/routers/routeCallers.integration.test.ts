import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Every route the app registers needs a renderer caller, or a named reason. A route with no caller
 * is code and a test surface that nothing in the product reaches.
 *
 * The check reads each renderer file after Bun's transpiler drops its comments and types, so a
 * comment that names a route, or a `typeof` of the client, is not a caller. A story file is not
 * product code and is left out.
 */

const RENDERER_ROOT = join(REPO_ROOT, 'src/renderer');

/** A route that stays with no renderer caller, with the reason it stays. */
const NO_RENDERER_CALLER: Record<string, string> = {
  // The window opens a tab's transaction at its first write (`manualCommit` on Run); the
  // live session tests open one directly through this route.
  'providerTabs.sessionBegin': 'the first write opens the transaction; the live session tests',
  // The video driver and the client integration suites seed saved queries through it over
  // HTTP. The renderer saves through `favoriteQueries.addFromTab`.
  'favoriteQueries.add':
    'seeding saved queries over HTTP (video driver, client integration suites)',
  // The activity routes the renderer does not call.
  'operationLogs.describeClearActivities': 'the filtered clear has no renderer caller yet',
  'operationLogs.clearActivities': 'the filtered clear has no renderer caller yet'
};

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // A test's fake route call is not a caller.
      if (entry.name !== '__tests__') files.push(...sourceFiles(path));
    } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.stories.tsx')) files.push(path);
  }
  return files;
}

const TS = new Bun.Transpiler({ loader: 'ts' });
const TSX = new Bun.Transpiler({ loader: 'tsx' });

/** The code of a source file: the transpiler's output, with no comment and no type. */
function codeOf(source: string, tsx: boolean): string {
  return (tsx ? TSX : TS).transformSync(source);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whether a source text names the route `ns.method`. The client call `trpc.ns.method`, a
 * destructured client `ns.method`, a route name string `'ns.method'` and a fetch path
 * `/ns.method?` all hold the same `ns.method` text.
 */
function namesRoute(source: string, path: string): boolean {
  const [ns = '', ...rest] = path.split('.');
  const method = rest.join('.');
  return new RegExp(`\\b${escapeRegExp(ns)}\\s*\\.\\s*${escapeRegExp(method)}\\b`).test(source);
}

describe('route callers', () => {
  let app: TestApp;
  let sources: string[];
  let paths: string[];

  beforeAll(async () => {
    app = await createTestApp('routeCallers');
    paths = Object.keys(app.router._def.procedures).sort();
    sources = sourceFiles(RENDERER_ROOT).map((file) =>
      codeOf(readFileSync(file, 'utf8'), file.endsWith('.tsx'))
    );
  });

  afterAll(() => app.cleanup());

  const hasCaller = (path: string) => sources.some((source) => namesRoute(source, path));

  it('every registered route has a renderer caller or a named reason', () => {
    expect(paths.length).toBeGreaterThan(200);
    const orphans = paths.filter((path) => !hasCaller(path) && !(path in NO_RENDERER_CALLER));
    expect(orphans).toEqual([]);
  });

  it('the named list has no stale entry', () => {
    for (const path of Object.keys(NO_RENDERER_CALLER)) {
      expect(paths).toContain(path);
      expect(hasCaller(path)).toBe(false);
    }
  });

  it('the scanner finds a route used through a destructured client and a string name', () => {
    expect(hasCaller('favoriteQueries.addFromTab')).toBe(true);
    expect(
      namesRoute(
        'const { favoriteQueries } = deps.trpc; favoriteQueries.addFromTab.mutate({})',
        'favoriteQueries.addFromTab'
      )
    ).toBe(true);
    expect(namesRoute("route: 'tab.addQuery'", 'tab.addQuery')).toBe(true);
    expect(namesRoute('fetch(`/tab.addQuery?batch=1`)', 'tab.addQuery')).toBe(true);
    expect(namesRoute('trpc.tab.addQuery.mutate(x)', 'tab.addQuery')).toBe(true);
    expect(namesRoute('trpc.tab.addQueryX.mutate(x)', 'tab.addQuery')).toBe(false);
  });

  it('the scanner does not count a comment or a type-only mention', () => {
    const code = codeOf(
      [
        '// trpc.themes.getById.query({ id })',
        '/** `snippets.getDefaultQuery` has no reader. */',
        'type Get = typeof trpcClient.themes.getById;',
        'export const run = (c: { tab: { get: { query(x: unknown): unknown } } }) =>',
        "  c.tab.get.query({ id: 'x' });"
      ].join('\n'),
      false
    );
    expect(namesRoute(code, 'themes.getById')).toBe(false);
    expect(namesRoute(code, 'snippets.getDefaultQuery')).toBe(false);
    expect(namesRoute(code, 'tab.get')).toBe(true);
  });
});

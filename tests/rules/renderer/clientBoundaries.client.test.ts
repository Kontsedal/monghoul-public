import { existsSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { isLogicFile, isViewLayer } from '@tests/helpers/client/fileKind';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';
import { FEATURE_EDGES } from './featureEdges.baseline';

/**
 * The renderer's import boundaries. Every import form is read through the parse of
 * `tests/helpers/sourceCode.ts`: a static import or export, a side-effect import, a dynamic import
 * with a string or a template with no `${}`, and `require`. A relative path is resolved against
 * its file, so `../components/../features/x` counts as `features/`.
 *
 * **The file kind.** A file is view-layer when it is `*.tsx`, `*.bridge.ts`, `use[A-Z]*.ts`,
 * `*.view.*` or `*.css`, or lives in `components/`, `primitives/`, `hooks/`, `contexts/` or
 * `stories/` (`tests/helpers/client/fileKind.ts`). Every other `.ts` file is logic. A logic file imports no
 * React package, no renderer module that resolves to a view-layer file, and names no type of the
 * ambient `React` or `JSX` namespace, which needs no import; it uses the plain shapes of
 * `platform/viewTypes.ts` instead.
 *
 * **The folders.** `components/` and `primitives/` import nothing from `features/`, `workspace/`,
 * `results/` or the renderer's root. A feature imports no other feature, and `platform/`, `data/`,
 * `results/`, `editor/`, `components/` and `primitives/` import no feature; the renderer's root
 * and `workspace/` compose, and may import any folder. The edges that stood when the rule came in
 * are in `featureEdges.baseline.ts`, a list that only shrinks. No renderer file imports a MongoDB
 * driver module.
 *
 * Biome's `noRestrictedImports` gives fast feedback on part of this in `biome.json`: the React
 * packages and the view-layer names and folders a logic file's specifier can show, and the folders
 * `components/` and `primitives/` may not import. Only this test holds the rest: a specifier has no
 * extension, so only a resolver sees that it names a `.tsx` file, and Biome cannot see an ambient
 * `React` type or a relative path that climbs into another folder.
 */

const SRC = join(process.cwd(), 'src/renderer');
const SEP = SRC.includes('\\') ? '\\' : '/';

/** The parsed files of a renderer folder (`''` for all), each with its absolute path, read once. */
const parsed = new Map<string, Array<SourceFile & { path: string }>>();
const filesOf = (folder: string) => {
  const cached = parsed.get(folder);
  if (cached) return cached;
  const files = readSources(`src/renderer/${folder}`, /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/).map(
    (file) => Object.assign(file, { path: join(process.cwd(), file.name) })
  );
  parsed.set(folder, files);
  return files;
};

/** A renderer path from `src/renderer`, with `/`. */
const fromSrc = (path: string) => relative(SRC, path).split(SEP).join('/');

/** Whether the code names a type of the ambient `React` or `JSX` namespace: not a comment or string. */
function namesReactType(file: SourceFile): boolean {
  return /(^|[^\w.$])(React|JSX)\s*\.\s*[A-Za-z_$]/m.test(file.bare);
}

/** Every module the file imports, re-exports, loads with `import()` or `require()`. */
const specifiers = (file: SourceFile) => file.imports.map((each) => each.specifier);

/** A planted file under `src/renderer`, with its absolute path. */
const planted = (text: string, path = 'features/x/y.ts') =>
  Object.assign(sampleSource(`src/renderer/${path}`, text), { path: join(SRC, path) });

/** React and every package built on it. */
const isReactPackage = (specifier: string) =>
  /^(react|react-dom|react-[\w-]+|@kontsedal\/olas-react|@dnd-kit\/[\w-]+|cmdk|@monaco-editor\/react)(\/|$)/.test(
    specifier
  );

/** The path a renderer specifier names, resolved but not checked, or null for a package. */
function targetOf(file: string, specifier: string): string | null {
  if (specifier.startsWith('@renderer/')) return join(SRC, specifier.slice('@renderer/'.length));
  if (specifier === '@renderer') return SRC;
  if (specifier.startsWith('.')) return resolve(dirname(file), specifier);
  return null;
}

/** The renderer file a specifier names, or null for a package or a path that names no file. */
function rendererFile(file: string, specifier: string): string | null {
  const target = targetOf(file, specifier)?.split('?')[0];
  if (!target) return null;
  const tries = ['', '.ts', '.tsx', '.mts', '.css'].map((ext) => target + ext);
  tries.push(join(target, 'index.ts'), join(target, 'index.tsx'));
  return tries.find((path) => existsSync(path) && statSync(path).isFile()) ?? null;
}

/**
 * Whether `specifier`, imported from `file`, is a React package or a view-layer module. A path that
 * names no file is judged by its name, as if it were a `.ts` file: `./x.bridge` is view-layer.
 */
function isViewImport(file: string, specifier: string): boolean {
  if (isReactPackage(specifier)) return true;
  const found = rendererFile(file, specifier);
  if (found) return found.startsWith(SRC + SEP) && isViewLayer(fromSrc(found));
  const target = targetOf(file, specifier);
  return target !== null && isViewLayer(`${fromSrc(target)}.ts`);
}

/**
 * The logic files allowed one React package, each with the package and the reason. A stale entry
 * fails: the file must still be logic and still import the package.
 */
const KIND_EXEMPT: Record<string, { specifier: string; reason: string }> = {
  'editor/monacoSetup.ts': {
    specifier: '@monaco-editor/react',
    reason:
      'it takes only `loader`, to point it at the bundled Monaco, and renders nothing; the ' +
      'completion modules import `monaco` from it, so a `.tsx` name would make them view-layer too'
  }
};

/** Each import of a logic file that crosses the file-kind boundary, as `file -> specifier`. */
function kindLeaks(file: SourceFile & { path: string }): string[] {
  const path = fromSrc(file.path);
  if (!isLogicFile(path)) return [];
  return specifiers(file)
    .filter((specifier) => isViewImport(file.path, specifier))
    .filter((specifier) => KIND_EXEMPT[path]?.specifier !== specifier)
    .map((specifier) => `${path} -> ${specifier}`);
}

/**
 * The folder a renderer path belongs to: `features/<name>` for a feature, the top folder
 * otherwise, and `root` for a file at the renderer's root.
 */
function areaOf(path: string): string {
  const parts = path.split('/');
  if (parts.length === 1) return 'root';
  if (parts[0] === 'features' && parts[1]) return `features/${parts[1]}`;
  return parts[0] ?? 'root';
}

/** The area a specifier reaches from `file`, or null for a package. */
function areaReached(file: string, specifier: string): string | null {
  const found = rendererFile(file, specifier) ?? targetOf(file, specifier);
  if (!found || !(found + SEP).startsWith(SRC + SEP) || found === SRC) return null;
  return areaOf(fromSrc(found));
}

/** The folders the shared components may not import: the app's own code. */
const APP_CODE = (area: string) =>
  area === 'root' || area === 'workspace' || area === 'results' || area.startsWith('features/');

/** Each import of a shared component that reaches the app's own code, as `file -> specifier`. */
const sharedLeaks = (file: SourceFile & { path: string }) =>
  specifiers(file)
    .filter((specifier) => {
      const area = areaReached(file.path, specifier);
      return area !== null && APP_CODE(area);
    })
    .map((specifier) => `${fromSrc(file.path)} -> ${specifier}`);

/** The folders that may not import a feature, beside the features themselves. */
const SHARED_FOLDERS = ['platform', 'data', 'results', 'editor', 'components', 'primitives'];

/** The edge an import makes, as `from -> to`, when the folder rule forbids it; else null. */
function forbiddenEdge(file: string, specifier: string): string | null {
  const from = areaOf(fromSrc(file));
  const to = areaReached(file, specifier);
  if (!to?.startsWith('features/') || to === from) return null;
  if (!from.startsWith('features/') && !SHARED_FOLDERS.includes(from)) return null;
  return `${from} -> ${to}`;
}

/** Every forbidden edge of the files, with the number of import statements that make it. */
function edgesOf(files: Array<SourceFile & { path: string }>): Map<string, number> {
  const edges = new Map<string, number>();
  for (const file of files) {
    for (const specifier of specifiers(file)) {
      const edge = forbiddenEdge(file.path, specifier);
      if (edge) edges.set(edge, (edges.get(edge) ?? 0) + 1);
    }
  }
  return edges;
}

/**
 * A MongoDB driver module: the `mongodb` driver, `bson` and every `mongodb-*` package, with any
 * subpath. The renderer imports none of them: a driver type or call in the client would tie the
 * client to one engine and pull the driver into the renderer bundle.
 */
function isDriver(specifier: string): boolean {
  return /^(mongodb|bson|mongodb-[\w.-]+)(\/|$)/.test(specifier);
}

// Each case below reads the parse of the whole renderer, about 2 s the first time and shared after.
describe('the file-kind boundary: a logic file imports no React or view-layer module', {
  timeout: 30_000
}, () => {
  it('a logic .ts file anywhere in the renderer imports no React package and no view-layer module', () => {
    expect(filesOf('').flatMap(kindLeaks).sort()).toEqual([]);
  });

  it('a logic .ts file anywhere in the renderer names no type of the ambient React or JSX namespace', () => {
    const naming = filesOf('')
      .filter((file) => isLogicFile(fromSrc(file.path)) && namesReactType(file))
      .map((file) => fromSrc(file.path));
    expect(naming.sort()).toEqual([]);
  });

  it('each exemption is still needed: the file is logic and still imports the package', () => {
    for (const [path, { specifier }] of Object.entries(KIND_EXEMPT)) {
      expect(isLogicFile(path)).toBe(true);
      const file = filesOf('').find((each) => fromSrc(each.path) === path);
      expect(file && specifiers(file)).toContain(specifier);
    }
  });

  it('the control: the same matchers find React and view-layer imports in view-layer files', () => {
    const files = filesOf('').filter((file) => isViewLayer(fromSrc(file.path)));
    const react = files.filter((file) => specifiers(file).some(isReactPackage));
    expect(react.length).toBeGreaterThan(100);
    const views = files.filter((file) =>
      specifiers(file).some(
        (specifier) => !isReactPackage(specifier) && isViewImport(file.path, specifier)
      )
    );
    expect(views.length).toBeGreaterThan(100);
    expect(files.filter(namesReactType).length).toBeGreaterThan(10);
  });
});

describe('the folder boundaries', { timeout: 30_000 }, () => {
  it.each(['components', 'primitives'])(
    '%s/ imports nothing from features/, workspace/, results/ or the root',
    (folder) => {
      expect(filesOf(folder).flatMap(sharedLeaks)).toEqual([]);
    }
  );

  it('the control: the same matcher finds the app code that features/ and the root import', () => {
    const reaching = filesOf('features').filter((file) => sharedLeaks(file).length > 0);
    expect(reaching.length).toBeGreaterThan(100);
  });

  it('no renderer file imports a MongoDB driver module: mongodb, bson or mongodb-*', () => {
    const importing = filesOf('').flatMap((file) =>
      specifiers(file)
        .filter(isDriver)
        .map((specifier) => `${fromSrc(file.path)} -> ${specifier}`)
    );
    expect(importing).toEqual([]);
  });
});

describe('the feature graph: no feature imports another, beyond the baseline', {
  timeout: 30_000
}, () => {
  it('no edge is new, and no edge grew past its baseline count', () => {
    const over = [...edgesOf(filesOf(''))]
      .filter(([edge, count]) => count > (FEATURE_EDGES[edge] ?? 0))
      .map(([edge, count]) => `${edge}: ${count}, baseline ${FEATURE_EDGES[edge] ?? 0}`);
    expect(over).toEqual([]);
  });

  it('no baseline entry is stale: an edge that is gone or smaller is lowered in the list', () => {
    const edges = edgesOf(filesOf(''));
    const stale = Object.entries(FEATURE_EDGES)
      .filter(([edge, count]) => (edges.get(edge) ?? 0) < count)
      .map(([edge, count]) => `${edge}: baseline ${count}, now ${edges.get(edge) ?? 0}`);
    expect(stale).toEqual([]);
  });

  it('the control: the matcher finds the edges the baseline lists', () => {
    expect(edgesOf(filesOf('')).size).toBeGreaterThan(20);
  });
});

/** The scanners themselves, against each import form they must catch. */
describe('the boundary scanners', () => {
  it('classify a file by its name and its top folder', () => {
    for (const view of [
      'features/x/x.view.tsx',
      'features/x/index.tsx',
      'features/x/x.bridge.ts',
      'features/x/useThing.ts',
      'features/x/x.view.types.ts',
      'features/x/x.css',
      'components/menu/menuItems.ts',
      'primitives/form/x.ts',
      'hooks/zoomLevel.ts',
      'contexts/x.ts',
      'stories/x.ts'
    ]) {
      expect(isViewLayer(view)).toBe(true);
    }
    for (const logic of [
      'features/x/x.controller.ts',
      'features/x/x.types.ts',
      'features/x/user.ts',
      'features/x/users.controller.ts',
      'features/x/components/y/y.controller.ts',
      'workspace/hooks.ts',
      'root.ts'
    ]) {
      expect(isLogicFile(logic)).toBe(true);
    }
  });

  it('find a React package, a view-layer module and a .tsx file imported by a logic file', () => {
    const leaks = (text: string) => kindLeaks(planted(text));
    expect(leaks("import { useState } from 'react';")).toHaveLength(1);
    expect(leaks("import type { ReactNode } from 'react';")).toHaveLength(1);
    expect(leaks("import { FaTable } from 'react-icons/fa';")).toHaveLength(1);
    expect(leaks("import { use } from '@kontsedal/olas-react';")).toHaveLength(1);
    expect(leaks("import { useSortable } from '@dnd-kit/sortable';")).toHaveLength(1);
    expect(leaks("import { useX } from './x.bridge';")).toHaveLength(1);
    expect(leaks("import { useThing } from './useThing';")).toHaveLength(1);
    expect(leaks("import type { P } from './x.view.types';")).toHaveLength(1);
    expect(leaks("import { x } from '@renderer/contexts/drawerContext';")).toHaveLength(1);
    // Real `.tsx` files, by alias, relative path, `import()` and a re-export.
    expect(leaks("import { App } from '@renderer/app.view';")).toHaveLength(1);
    expect(leaks("import { x } from '@renderer/utils/dateDisplayFormat';")).toHaveLength(1);
    expect(leaks("const m = import('../../utils/dateDisplayFormat');")).toHaveLength(1);
    expect(leaks('const m = import(`../../utils/dateDisplayFormat`);')).toHaveLength(1);
    expect(leaks("export { Menu } from '@renderer/components/menu';")).toHaveLength(1);
    expect(leaks("const m = require('../../components/menu');")).toHaveLength(1);
  });

  it('do not count a logic import, a comment, or any import of a view-layer file', () => {
    const leaks = (text: string, path = 'features/x/y.ts') => kindLeaks(planted(text, path));
    expect(leaks("import { x } from '@renderer/utils/dateDisplayText';")).toEqual([]);
    expect(leaks("import { x } from '@renderer/platform/viewTypes';")).toEqual([]);
    expect(leaks("import { x } from './user.controller';")).toEqual([]);
    expect(leaks("import { x } from '@kontsedal/olas-core';")).toEqual([]);
    expect(leaks("// import { useState } from 'react';\nexport {};")).toEqual([]);
    for (const view of [
      'features/x/y.tsx',
      'features/x/y.bridge.ts',
      'features/x/useY.ts',
      'components/y.ts'
    ]) {
      expect(leaks("import { useState } from 'react';", view)).toEqual([]);
    }
  });

  it('find the app code a shared component imports, through every import form', () => {
    const leaks = (text: string, path = 'components/x/y.tsx') => sharedLeaks(planted(text, path));
    expect(leaks("import { x } from '@renderer/features/sidebar';")).toHaveLength(1);
    expect(leaks("export * from '../../workspace/tabContent';")).toHaveLength(1);
    expect(leaks("const v = import('../../results');")).toHaveLength(1);
    expect(leaks('const v = import(`../features/footer`);', 'primitives/y.ts')).toHaveLength(1);
    expect(
      leaks("import { x } from '../components/../features/x';", 'components/y.ts')
    ).toHaveLength(1);
    expect(leaks("export { default } from '../../app';")).toHaveLength(1);
    expect(leaks("const m = require('../../root');")).toHaveLength(1);
  });

  it('do not count a comment, another shared folder, or a package', () => {
    const leaks = (text: string) => sharedLeaks(planted(text, 'components/x/y.tsx'));
    expect(leaks("// import x from '../../features/sidebar';")).toEqual([]);
    expect(leaks("import { x } from '../../primitives/form/button';")).toEqual([]);
    expect(leaks("import { x } from '@renderer/utils/logger';")).toEqual([]);
    expect(leaks("import { x } from 'features';")).toEqual([]);
  });

  it('find a feature edge through every import form, and not one the folders may make', () => {
    const edges = (text: string, path: string) => [...edgesOf([planted(text, path)]).keys()];
    expect(edges("import { x } from '@renderer/features/b/y';", 'features/a/x.ts')).toEqual([
      'features/a -> features/b'
    ]);
    expect(edges("export * from '../b/y';", 'features/a/x.ts')).toEqual([
      'features/a -> features/b'
    ]);
    expect(edges("const m = import('../features/b');", 'results/x.tsx')).toEqual([
      'results -> features/b'
    ]);
    expect(edges("const m = require('../features/b/y');", 'platform/x.ts')).toEqual([
      'platform -> features/b'
    ]);
    expect(edges("import { x } from '../../features/b/y';", 'editor/a/x.ts')).toEqual([
      'editor -> features/b'
    ]);
    expect(edges("import { x } from './components/y';", 'features/a/x.ts')).toEqual([]);
    expect(edges("import { x } from '@renderer/features/a/y';", 'features/a/b/x.ts')).toEqual([]);
    expect(edges("import { x } from '@renderer/features/b/y';", 'workspace/x.ts')).toEqual([]);
    expect(edges("import { x } from './features/b/y';", 'app.tsx')).toEqual([]);
    expect(edges("// import { x } from '@renderer/features/b/y';", 'features/a/x.ts')).toEqual([]);
  });

  it('find a driver module through every import form, and not a comment or a look-alike', () => {
    const drivers = (text: string) => specifiers(planted(text)).filter(isDriver);
    expect(drivers("import { ObjectId } from 'bson';")).toEqual(['bson']);
    expect(drivers("import type { Db } from 'mongodb';")).toEqual(['mongodb']);
    expect(drivers("export { MongoClient } from 'mongodb/lib/mongo_client';")).toEqual([
      'mongodb/lib/mongo_client'
    ]);
    expect(drivers("import 'mongodb-connection-string-url';")).toEqual([
      'mongodb-connection-string-url'
    ]);
    expect(drivers("const m = import('mongodb');")).toEqual(['mongodb']);
    expect(drivers('const m = import(`bson`);')).toEqual(['bson']);
    expect(drivers("const m = require('mongodb-query-parser');")).toEqual(['mongodb-query-parser']);
    expect(drivers("// import { ObjectId } from 'bson';")).toEqual([]);
    expect(drivers("/* import { Db } from 'mongodb'; */")).toEqual([]);
    expect(drivers("import { x } from '@renderer/features/mongodbFilter';")).toEqual([]);
    expect(drivers("import { x } from './bsonValue';")).toEqual([]);
    expect(drivers("import { x } from 'mongodbx';")).toEqual([]);
    expect(drivers("import { x } from '@shared/bson';")).toEqual([]);
  });

  it('find an ambient React or JSX type outside a comment', () => {
    const names = (text: string) => namesReactType(planted(text));
    expect(names('type P = { onSubmit: (e: React.FormEvent) => void };')).toBe(true);
    expect(names('type P = { ref: React.RefObject<HTMLDivElement | null> };')).toBe(true);
    expect(names('type P = { set: React.Dispatch<\n  React.SetStateAction<string>\n> };')).toBe(
      true
    );
    expect(names('type P = { render: () => JSX.Element };')).toBe(true);
    expect(names('type P = { ref: React .RefObject<HTMLDivElement> };')).toBe(true);
    expect(names('/** React `SetStateAction` shape. */\nexport {};')).toBe(false);
    expect(names('// a React.RefObject before this step\nexport {};')).toBe(false);
    expect(names("const label = 'React.FormEvent';")).toBe(false);
    expect(names('const x = myReact.value;')).toBe(false);
    expect(names('type T = ElementRef<HTMLDivElement>;')).toBe(false);
  });
});

/**
 * The two modal catalogs are named in exactly one place, `workspace/modals/install.tsx`, and this file
 * keeps those two calls from being dropped, and from drifting back onto the boot path.
 *
 * Why a source test (the `sourceText.ts` class): the wiring is invisible at runtime from a
 * unit test's vantage point. `installModalControllers(MODAL_CONTROLLERS)` runs at module scope of
 * a file no test renders, and so does `installModalResolver(resolveRegistryModal)`; if either
 * disappeared, every controller test and every bridge test would still pass, and the app would
 * open modals that render an empty frame (no controller) or refuse to open at all (no resolver).
 *
 * Two properties are defended here:
 *
 * 1. **No window shows a blank frame.** `React.lazy` suspends on first render even when the
 *    module is cached, so a lazy catalog makes every cold modal open flash. Most windows load on
 *    their first open, but through `installModalLoader`: `ModalProvider` waits for the load and
 *    then puts the whole window on the stack. Nothing in either catalog uses `React.lazy`.
 * 2. **Nothing on the path to a first paint may name them.** `main.tsx` awaits `trpc.tsx` *before*
 *    its first `render()`, so an install there would make drawing an empty shell parse every modal
 *    component, every controller, and the Monaco three of those views reach.
 *    `scripts/checks/boot-budget.ts` fails the build over it.
 *
 * `install.tsx` is imported only by the two window modules. Also asserted below, because a detached
 * window never loads `app.tsx` and would otherwise be unable to resolve the export, schema and
 * favorite modals its query tab opens.
 */

import { installModalControllers } from '@renderer/workspace/modals/controllerRegistry';
import { installModalResolver } from '@renderer/workspace/modals/modalSystem';
import { readRendererFile } from '@tests/helpers/client/sourceText';
import { type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

/** The modules a file imports, of any form, from the parse: a doc comment cannot count. */
const importsOf = (file: SourceFile) => file.imports.map((each) => each.specifier);

/** The calls a file makes as statements of the module itself, at load. */
const moduleCalls = (file: SourceFile) =>
  (file.program.body as any[])
    .filter((statement) => statement.type === 'ExpressionStatement')
    .map((statement) => statement.expression)
    .filter((expression) => expression?.type === 'CallExpression')
    .map((call) => file.textOf(call));

/** The sorted keys of a module-level map. */
const mapIds = (file: SourceFile, name: string) => file.objectKeysOf(name).sort();

const install = readRendererFile('workspace/modals/install.tsx');

describe('workspace/modals/install.tsx installs both modal catalogs', () => {
  it('installs the controller catalog at module scope', () => {
    expect(install.imports).toContainEqual(
      expect.objectContaining({
        specifier: '@renderer/workspace/modals/controllerCatalog',
        names: ['MODAL_CONTROLLERS']
      })
    );
    expect(moduleCalls(install)).toContain('installModalControllers(MODAL_CONTROLLERS)');
  });

  it('installs the component resolver and the loader at module scope', () => {
    expect(install.imports).toContainEqual(
      expect.objectContaining({
        specifier: './registry',
        names: ['loadRegistryModal', 'resolveRegistryModal']
      })
    );
    expect(moduleCalls(install)).toEqual(
      expect.arrayContaining([
        'installModalResolver(resolveRegistryModal)',
        'installModalLoader(loadRegistryModal)'
      ])
    );
  });

  it('the module-scope check skips a call inside a function', () => {
    const planted = sampleSource(
      'src/renderer/x.ts',
      'function later() { installModalLoader(load); }\ninstallModalResolver(resolve);'
    );
    expect(moduleCalls(planted)).toEqual(['installModalResolver(resolve)']);
  });

  it('never uses React.lazy, which flashes on every cold open', () => {
    // `lazy(` makes a cold modal open flash. A window that loads on its first open goes through
    // `loadRegistryModal`, which `ModalProvider` awaits.
    const lazy = (file: SourceFile) =>
      file.calls.some((name) => name === 'lazy' || name.endsWith('.lazy'));
    for (const file of ['workspace/modals/controllerCatalog.ts', 'workspace/modals/registry.tsx']) {
      expect({ file, lazy: lazy(readRendererFile(file)) }).toEqual({ file, lazy: false });
    }
    const planted = "// lazy(() => import('./a'))\nconst A = React.lazy(() => import('./a'));";
    expect(lazy(sampleSource('src/renderer/x.ts', planted))).toBe(true);
  });
});

describe('the views and the controllers load together', () => {
  const registry = readRendererFile('workspace/modals/registry.tsx');
  const catalog = readRendererFile('workspace/modals/controllerCatalog.ts');

  it('names the same windows at boot in both catalogs', () => {
    const views = mapIds(registry, 'registry');
    expect(views.length).toBeGreaterThan(2);
    expect(mapIds(catalog, 'MODAL_CONTROLLERS')).toEqual(views);
  });

  it('names the same windows that load on their first open, except the controller-less diff', () => {
    const views = mapIds(registry, 'viewLoaders');
    expect(views.length).toBeGreaterThan(20);
    const controllers = mapIds(catalog, 'MODAL_CONTROLLER_LOADERS');
    expect(views.filter((id) => id !== 'document-diff')).toEqual(controllers);
  });
});

describe('the catalogs are off the path to a first paint', () => {
  it('trpc.tsx names neither catalog', () => {
    // `main.tsx` awaits `import('./trpc')` before its first render, so an import here is an import
    // the shell waits on. See `scripts/checks/boot-budget.ts`.
    const trpc = readRendererFile('trpc.tsx');
    const catalogs = importsOf(trpc).filter((specifier) =>
      /controllerCatalog|modals\/registry|modals\/install/.test(specifier)
    );
    expect(catalogs).toEqual([]);
    expect(trpc.calls).not.toContain('installModalControllers');
    // The control: the file's imports are read at all.
    expect(importsOf(trpc).length).toBeGreaterThan(3);
  });

  it('both window modules install the catalogs', () => {
    // Two windows, two entry points. A detached window never loads `app.tsx`.
    expect(importsOf(readRendererFile('app.tsx'))).toContain('@renderer/workspace/modals/install');
    expect(importsOf(readRendererFile('detachedWindow.tsx'))).toContain(
      '@renderer/workspace/modals/install'
    );
  });
});

describe('the modal system does not name the catalogs', () => {
  it('modalSystem.tsx imports neither registry', () => {
    // A static import here is what cost the 47 test files. The file's own doc comment explains
    // the inversion by naming both, which the parse does not count.
    const imports = importsOf(readRendererFile('workspace/modals/modalSystem.tsx'));
    expect(imports.length).toBeGreaterThan(3);
    expect(imports.filter((each) => /modals\/registry|controllerRegistry/.test(each))).toEqual([]);
  });

  it('exposes the resolver seam the app installs into, and the controller accessor', () => {
    expect(typeof installModalResolver).toBe('function');
    expect(typeof installModalControllers).toBe('function');
  });

  it('the controller registry holds the accessor, not the modals', () => {
    // Every `.controller` import belongs to `controllerCatalog.ts`.
    const imports = importsOf(readRendererFile('workspace/modals/controllerRegistry.ts'));
    expect(imports.filter((each) => each.includes('.controller'))).toEqual([]);
    expect(
      importsOf(readRendererFile('workspace/modals/controllerCatalog.ts')).some((each) =>
        each.includes('.controller')
      )
    ).toBe(true);
  });
});

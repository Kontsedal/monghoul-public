/**
 * The renderer's two kinds of file, decided by the path alone. A feature folder holds both layers,
 * so the folder cannot say which layer a file is in: its name does.
 *
 * A file is **view-layer** when it is `*.tsx`, `*.bridge.ts`, `use[A-Z]*.ts`, `*.view.*` or
 * `*.css`, or lives in one of `VIEW_FOLDERS`. Every other `.ts` file is **logic**: it runs outside
 * React. `tests/rules/renderer/clientBoundaries.client.test.ts` holds the rule that a logic file imports
 * no React package and no view-layer module.
 */

/** The top folders of `src/renderer` whose files are all view-layer. */
export const VIEW_FOLDERS = ['components', 'primitives', 'hooks', 'contexts', 'stories'];

/** Whether a renderer file, by its path from `src/renderer` with `/`, is view-layer. */
export function isViewLayer(path: string): boolean {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return (
    path.endsWith('.tsx') ||
    path.endsWith('.css') ||
    base.endsWith('.bridge.ts') ||
    /^use[A-Z].*\.ts$/.test(base) ||
    base.includes('.view.') ||
    VIEW_FOLDERS.includes(path.split('/')[0] ?? '')
  );
}

/** Whether a renderer file, by its path from `src/renderer` with `/`, is logic. */
export const isLogicFile = (path: string) =>
  /\.m?ts$/.test(path) && !path.endsWith('.d.ts') && !isViewLayer(path);

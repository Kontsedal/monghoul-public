/**
 * Finds the npm packages that ship in the app: the modules in the sidecar bundle, the modules
 * and assets in the renderer bundle, and the type files the renderer embeds as text.
 *
 * It builds both bundles in memory and writes nothing. The sidecar build uses the entry and the
 * defines of `scripts/release/build-server.ts`; the renderer build uses `vite.config.ts`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { type Component, isLicenseFileName, type LicenseFile } from './render';

export type Bundle = 'sidecar' | 'renderer';

/**
 * The package folder of a module path, as a path relative to the repo, or null. A relative
 * module path is read from `base`.
 */
export function packageDirOf(root: string, base: string, modulePath: string): string | null {
  const path = relative(root, resolve(base, modulePath.replace(/^\0/, '').split('?')[0] as string))
    .split('\\')
    .join('/');
  const at = path.lastIndexOf('node_modules/');
  if (at < 0) return null;
  const parts = path.slice(at + 'node_modules/'.length).split('/');
  const size = parts[0]?.startsWith('@') ? 2 : 1;
  if (parts.length < size) return null;
  return [path.slice(0, at + 'node_modules/'.length - 1), ...parts.slice(0, size)].join('/');
}

async function sidecarModules(root: string): Promise<string[]> {
  const result = await Bun.build({
    entrypoints: [join(root, 'src/sidecar/index.ts')],
    target: 'bun',
    minify: true,
    metafile: true,
    define: { 'process.env.NODE_ENV': '"production"', __APP_VERSION__: '"0.0.0"' }
  });
  if (!result.success) throw new Error(`sidecar bundle failed:\n${result.logs.join('\n')}`);
  const inputs = (result as unknown as { metafile?: { inputs: Record<string, unknown> } }).metafile
    ?.inputs;
  if (!inputs) throw new Error('Bun.build returned no metafile');
  return Object.keys(inputs);
}

async function rendererModules(root: string): Promise<string[]> {
  const ids = new Set<string>();
  const collect = (): Plugin => ({
    name: 'collect-shipped-modules',
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk') for (const id of Object.keys(item.modules)) ids.add(id);
        else for (const name of item.originalFileNames) ids.add(name);
      }
    }
  });
  const { build } = await import('vite');
  await build({
    configFile: join(root, 'vite.config.ts'),
    root: join(root, 'src/renderer'),
    logLevel: 'error',
    plugins: [collect()],
    worker: { plugins: () => [collect()] },
    build: { write: false, emptyOutDir: false }
  });
  return [...ids];
}

/**
 * The packages whose type files `vite.config.ts` reads and embeds in the renderer as text. They
 * are not modules, so the bundle does not list them.
 */
export function embeddedTypePackages(viteConfig: string): string[] {
  const found = new Set<string>();
  for (const m of viteConfig.matchAll(/['"`]node_modules\/((@[\w.-]+\/)?[\w.-]+)/g)) {
    found.add(`node_modules/${m[1]}`);
  }
  return [...found];
}

/** Every shipped package folder, with the bundles it ships in. */
export async function shippedPackageDirs(root: string): Promise<Map<string, Set<Bundle>>> {
  const dirs = new Map<string, Set<Bundle>>();
  const add = (dir: string | null, bundle: Bundle) => {
    if (dir === null) return;
    dirs.set(dir, (dirs.get(dir) ?? new Set()).add(bundle));
  };
  for (const path of await sidecarModules(root)) add(packageDirOf(root, root, path), 'sidecar');
  for (const path of await rendererModules(root))
    add(packageDirOf(root, join(root, 'src/renderer'), path), 'renderer');
  const viteConfig = readFileSync(join(root, 'vite.config.ts'), 'utf8');
  for (const dir of embeddedTypePackages(viteConfig)) add(dir, 'renderer');
  return dirs;
}

function licenseOf(pkg: Record<string, unknown>): string {
  const field = pkg['license'];
  if (typeof field === 'string') return field;
  if (field && typeof field === 'object' && 'type' in field) return String(field.type);
  const list = pkg['licenses'];
  if (Array.isArray(list)) {
    return list.map((l) => (typeof l === 'string' ? l : String(l?.type))).join(' OR ');
  }
  return '';
}

/** Licence and notice files in a folder, sorted by name. */
export function readLicenseFiles(dir: string): LicenseFile[] {
  return readdirSync(dir)
    .filter((name) => isLicenseFileName(name) && statSync(join(dir, name)).isFile())
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
}

export function npmComponent(root: string, dir: string, usedIn: Iterable<Bundle>): Component {
  const pkg = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
  return {
    ecosystem: 'npm',
    name: String(pkg.name),
    version: String(pkg.version),
    license: licenseOf(pkg),
    files: readLicenseFiles(join(root, dir)),
    usedIn: [...usedIn].sort()
  };
}

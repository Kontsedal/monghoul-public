/**
 * Pack a Windows build into the Microsoft Store package.
 *
 * ```sh
 * bun run scripts/release/msstore-pack.ts # src-tauri/target/release → .msix bun run
 * scripts/release/msstore-pack.ts --spike # a placeholder identity, for a local test bun run
 * scripts/release/msstore-pack.ts --layout-only # stop after the folder, for Add-AppxPackage -Register bun
 * run scripts/release/msstore-pack.ts --from <dir> # take the files from another install folder
 * ```
 *
 * Tauri builds no MSIX. This script copies what the NSIS installer puts in its install folder (the
 * app exe, each `externalBin` sidecar and the `bundle.resources` under `_up_`), adds the Store
 * images, fills `packaging/msstore/AppxManifest.xml` and runs `makepri` and `makeappx` from the
 * Windows SDK. Microsoft signs the package after upload, so the script signs nothing.
 *
 * The identity comes from Partner Center → Product identity, copied into
 * `packaging/msstore/identity.json`. The values are not secret, because every installed package
 * shows them in its manifest. `--spike` puts a placeholder in all three. A package with the
 * placeholder installs only in developer mode and the Store refuses it.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import sharp from 'sharp';

const ROOT_DIR = join(dirname(Bun.main), '..', '..');
const TAURI_DIR = join(ROOT_DIR, 'src-tauri');
const MANIFEST_TEMPLATE = join(ROOT_DIR, 'packaging', 'msstore', 'AppxManifest.xml');
const IDENTITY_FILE = join(ROOT_DIR, 'packaging', 'msstore', 'identity.json');
const OUT_DIR = join(TAURI_DIR, 'target', 'release', 'bundle', 'msix');
const SDK_BIN = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';

const SPIKE_IDENTITY = {
  IDENTITY_NAME: 'Monghoul.Spike',
  PUBLISHER: 'CN=MonghoulSpike',
  PUBLISHER_DISPLAY_NAME: 'Monghoul spike'
};

interface TauriConf {
  version: string;
  bundle: { externalBin?: string[]; resources?: string[] };
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

function fail(message: string): never {
  console.error(`❌ ${message}`);
  process.exit(1);
}

/** `2.0.1` → `2.0.1.0`. The Store requires four numbers and a last number of 0. */
export function storeVersion(version: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    fail(
      `Version ${version} is not x.y.z. The Store takes numbers only, so set a release version.`
    );
  }
  return `${version}.0`;
}

/** `packaging/msstore/identity.json`, as Partner Center → Product identity shows it. */
interface StoreIdentity {
  identityName: string;
  publisher: string;
  publisherDisplayName: string;
}

function identity(): Record<string, string> {
  if (process.argv.includes('--spike')) return SPIKE_IDENTITY;
  const file = JSON.parse(readFileSync(IDENTITY_FILE, 'utf8')) as Partial<StoreIdentity>;
  const values = {
    IDENTITY_NAME: file.identityName,
    PUBLISHER: file.publisher,
    PUBLISHER_DISPLAY_NAME: file.publisherDisplayName
  };
  const missing = Object.entries(values).filter(([, v]) => !v);
  if (missing.length > 0) {
    fail(
      `${IDENTITY_FILE} has no ${missing.map(([k]) => k).join(', ')}. Copy them from Partner ` +
        'Center → Product identity, or pass --spike for a local test.'
    );
  }
  if (!values.PUBLISHER?.startsWith('CN=')) fail('publisher must start with "CN=".');
  return values as Record<string, string>;
}

/** The newest `makeappx.exe` and `makepri.exe` under the Windows 10 SDK. */
function sdkTool(name: 'makeappx.exe' | 'makepri.exe'): string {
  if (!existsSync(SDK_BIN)) fail(`No Windows SDK at ${SDK_BIN}.`);
  const versions = readdirSync(SDK_BIN)
    .filter((d) => /^10\.\d+\.\d+\.\d+$/.test(d))
    .sort((a, b) => Number(b.split('.')[2]) - Number(a.split('.')[2]));
  for (const v of versions) {
    const tool = join(SDK_BIN, v, 'x64', name);
    if (existsSync(tool)) return tool;
  }
  return fail(`No ${name} in the Windows SDK.`);
}

function run(tool: string, args: string[]): void {
  const result = spawnSync(tool, args, { stdio: 'inherit' });
  if (result.status !== 0) fail(`${basename(tool)} exited ${result.status}.`);
}

/** What the NSIS installer puts in the install folder, as [source, path in the layout]. */
function payload(from: string, conf: TauriConf): [string, string][] {
  const files: [string, string][] = [[join(from, 'monghoul.exe'), 'monghoul.exe']];
  for (const bin of conf.bundle.externalBin ?? []) {
    const name = `${basename(bin)}.exe`;
    files.push([join(from, name), name]);
  }
  // Tauri maps a resource path's `../` to `_up_/` in the install folder.
  for (const res of conf.bundle.resources ?? []) {
    const rel = res.replaceAll('../', '_up_/');
    files.push([join(from, rel), rel]);
  }
  return files;
}

/**
 * The Windows tile of `logo.svg`, edge to edge. The source carries the macOS grid's margin of
 * 100 on a 1024 canvas, which `generate-icons.ts` also crops for Windows.
 */
async function tile(): Promise<Buffer> {
  return sharp(join(ROOT_DIR, 'logo.svg'), { density: 300 })
    .resize(1024, 1024)
    .extract({ left: 100, top: 100, width: 824, height: 824 })
    .png()
    .toBuffer();
}

async function square(src: Buffer, size: number, out: string): Promise<void> {
  await sharp(src).resize(size, size).png().toFile(out);
}

/** The tile centred on a transparent wide canvas, at 80% of the height. */
async function wide(src: Buffer, width: number, height: number, out: string): Promise<void> {
  const side = Math.round(height * 0.8);
  const icon = await sharp(src).resize(side, side).png().toBuffer();
  await sharp({
    create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
  })
    .composite([{ input: icon, gravity: 'center' }])
    .png()
    .toFile(out);
}

/** The images the manifest names, with the scale and target-size variants `makepri` indexes. */
async function writeAssets(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const src = await tile();
  for (const [scale, factor] of [
    [100, 1],
    [125, 1.25],
    [150, 1.5],
    [200, 2],
    [400, 4]
  ] as const) {
    await square(src, Math.round(150 * factor), join(dir, `Square150x150Logo.scale-${scale}.png`));
    await square(src, Math.round(44 * factor), join(dir, `Square44x44Logo.scale-${scale}.png`));
    await square(src, Math.round(50 * factor), join(dir, `StoreLogo.scale-${scale}.png`));
    await wide(
      src,
      Math.round(310 * factor),
      Math.round(150 * factor),
      join(dir, `Wide310x150Logo.scale-${scale}.png`)
    );
  }
  // The taskbar and the Start list ask for an exact size, plated and unplated.
  for (const size of [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256]) {
    await square(src, size, join(dir, `Square44x44Logo.targetsize-${size}.png`));
    await square(src, size, join(dir, `Square44x44Logo.targetsize-${size}_altform-unplated.png`));
  }
}

async function main(): Promise<void> {
  if (process.platform !== 'win32') fail('makeappx runs on Windows only.');
  const conf = JSON.parse(readFileSync(join(TAURI_DIR, 'tauri.conf.json'), 'utf8')) as TauriConf;
  const version = storeVersion(conf.version);
  const values = { ...identity(), VERSION: version };
  const from = arg('--from') ?? join(TAURI_DIR, 'target', 'release');
  const layout = join(OUT_DIR, 'layout');

  rmSync(layout, { recursive: true, force: true });
  mkdirSync(layout, { recursive: true });
  for (const [source, rel] of payload(from, conf)) {
    if (!existsSync(source)) fail(`${source} is missing. Run the Windows build first.`);
    mkdirSync(dirname(join(layout, rel)), { recursive: true });
    copyFileSync(source, join(layout, rel));
  }
  await writeAssets(join(layout, 'Assets'));

  let manifest = readFileSync(MANIFEST_TEMPLATE, 'utf8');
  for (const [key, value] of Object.entries(values)) {
    manifest = manifest.replaceAll(`{{${key}}}`, value);
  }
  if (/\{\{\w+\}\}/.test(manifest)) fail('The manifest still holds a {{…}} value.');
  writeFileSync(join(layout, 'AppxManifest.xml'), manifest);

  // The config goes outside the layout, so it is not packed.
  const priConfig = join(OUT_DIR, 'priconfig.xml');
  const makepri = sdkTool('makepri.exe');
  run(makepri, ['createconfig', '/cf', priConfig, '/dq', 'en-US', '/pv', '10.0.0', '/o']);
  // The default config splits each scale into its own `resources.scale-N.pri`, which only a
  // bundle of resource packages uses. One package keeps every image in one `resources.pri`.
  writeFileSync(
    priConfig,
    readFileSync(priConfig, 'utf8').replace(/<packaging>[\s\S]*?<\/packaging>\s*/, '')
  );
  run(makepri, [
    'new',
    '/pr',
    layout,
    '/cf',
    priConfig,
    '/mn',
    join(layout, 'AppxManifest.xml'),
    '/of',
    join(layout, 'resources.pri'),
    '/o'
  ]);
  console.log(`✅ Layout: ${layout}`);
  if (process.argv.includes('--layout-only')) return;

  const msix = join(OUT_DIR, `Monghoul_${conf.version}_x64.msix`);
  run(sdkTool('makeappx.exe'), ['pack', '/d', layout, '/p', msix, '/o']);
  console.log(`✅ Package: ${msix}`);
}

if (import.meta.main) await main();

/**
 * The Bun runtime and ICU library the Mac App Store build compiles the sidecar with.
 *
 * ```sh
 * bun run scripts/release/mas-icu.ts                  # Apple Silicon
 * bun run scripts/release/mas-icu.ts --arch universal # both chips; the Intel one is checked but not run
 * ```
 *
 * App Review refuses a binary that calls Apple's ICU (`/usr/lib/libicucore.A.dylib`): its ICU
 * functions are non-public API. Bun links that library on macOS for `Intl`, so the stock sidecar
 * is refused. This script, for the Bun that runs it:
 *
 * 1. Builds ICU 78.3 as static libraries, with ICU's own versioned names (`ucal_open_78`).
 * 2. Links them into `libmonghoul-icu.dylib`, which exports each ICU function Bun imports under a
 *    same-length new name (`_mcal_open` for `_ucal_open`), and nothing else.
 * 3. Downloads Bun's runtime for that version, renames its ICU imports to those names
 *    (`lib/release/machoImports.ts`) and points its `libicucore` load command at the library, at
 *    `@executable_path/../Frameworks/` so the sidecar in `Contents/MacOS` finds it.
 * 4. Checks: no `libicucore`, no plain ICU name left, every import bound to the library. On the
 *    host's own chip it also runs the patched runtime once.
 *
 * `mas-pack.ts` compiles the sidecar with that runtime (`--compile-executable-path`) and puts the
 * library in `Contents/Frameworks`. The website builds keep the stock Bun and Apple's ICU.
 * Everything lands in `~/.cache/monghoul-mas-icu/`, and a step whose output exists is skipped.
 * Apple's ICU and ICU 78.3 differ in a few date patterns (Japanese, Chinese and Arabic dates use
 * ICU's plain CLDR patterns, not Apple's), so the store build prints those slightly differently.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { $ } from 'bun';
import {
  plainIcuImports,
  renamedIcuSymbol,
  renameImports,
  systemIcuImports
} from '../lib/release/machoImports';

export type MasArch = 'arm64' | 'x64';

const ICU_VERSION = '78.3';
const ICU_MAJOR = ICU_VERSION.split('.')[0];
const ICU_URL = `https://github.com/unicode-org/icu/releases/download/release-${ICU_VERSION}/icu4c-${ICU_VERSION}-sources.tgz`;
/** SHA-512 of the ICU 78.3 source archive, checked against the release's SHASUM512.txt. */
const ICU_SHA512 =
  '04a49455e1489030c520a4bfd2664fa2171e7938d08f2acdbbcb1fda976639fd8b1f0704f2eec89ba59a7b6d118ceaab6ec5a096e40d9085a0895d91ce225245';
/** Bun's oldest macOS, which ICU is built for too. */
const MACOS_MIN = '13.0';
const SYSTEM_ICU = '/usr/lib/libicucore.A.dylib';
export const ICU_LIBRARY = 'libmonghoul-icu.dylib';
const INSTALL_NAME = `@executable_path/../Frameworks/${ICU_LIBRARY}`;

const CLANG_ARCH: Record<MasArch, string> = { arm64: 'arm64', x64: 'x86_64' };
const BUN_ZIP: Record<MasArch, string> = { arm64: 'bun-darwin-aarch64', x64: 'bun-darwin-x64' };

const CACHE = join(homedir(), '.cache', 'monghoul-mas-icu');

/** Where this script leaves the patched runtime and the library for one chip. */
export function masIcuDir(bunVersion: string, arch: MasArch): string {
  return join(CACHE, `bun-${bunVersion}-icu-${ICU_VERSION}`, arch);
}

/** The patched runtime, in `MacOS/` beside `Frameworks/`, as in the app bundle. */
export function masRuntime(bunVersion: string, arch: MasArch): string {
  return join(masIcuDir(bunVersion, arch), 'MacOS', 'bun');
}

/** The renamed ICU library the patched runtime loads. */
export function masIcuLibrary(bunVersion: string, arch: MasArch): string {
  return join(masIcuDir(bunVersion, arch), 'Frameworks', ICU_LIBRARY);
}

/** The `-arch`, SDK and minimum macOS flags every compile and link here uses. */
async function targetFlags(arch: MasArch): Promise<string[]> {
  const sdk = (await $`xcrun --show-sdk-path`.quiet().text()).trim();
  return ['-arch', CLANG_ARCH[arch], '-isysroot', sdk, `-mmacos-version-min=${MACOS_MIN}`];
}

async function download(url: string, to: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  await Bun.write(to, response);
}

function sha(path: string, algorithm: 'sha256' | 'sha512'): string {
  return new Bun.CryptoHasher(algorithm).update(readFileSync(path)).digest('hex');
}

async function icuSource(): Promise<string> {
  const root = join(CACHE, `icu-${ICU_VERSION}`);
  const source = join(root, 'src', 'icu', 'source');
  if (existsSync(join(source, 'runConfigureICU'))) return source;
  mkdirSync(root, { recursive: true });
  const archive = join(root, `icu4c-${ICU_VERSION}-sources.tgz`);
  console.log(`\n⬇️  ICU ${ICU_VERSION}`);
  await download(ICU_URL, archive);
  if (sha(archive, 'sha512') !== ICU_SHA512) throw new Error(`${archive} has the wrong SHA-512.`);
  mkdirSync(join(root, 'src'), { recursive: true });
  await $`tar -xzf ${archive} -C ${join(root, 'src')}`;
  return source;
}

/**
 * Static ICU for one chip, with the data compiled in. A chip that is not the host's is
 * cross-built: ICU's build runs its own tools, which come from the host's build directory.
 */
async function buildIcu(arch: MasArch, hostBuild: string | null): Promise<string> {
  const root = join(CACHE, `icu-${ICU_VERSION}`);
  const prefix = join(root, arch);
  const build = join(root, `build-${arch}`);
  if (existsSync(join(prefix, 'lib', 'libicudata.a'))) return build;
  const source = await icuSource();
  rmSync(build, { recursive: true, force: true });
  mkdirSync(build, { recursive: true });
  const flags = (await targetFlags(arch)).join(' ');
  const sdk = (await $`xcrun --show-sdk-path`.quiet().text()).trim();
  // The Command Line Tools clang does not search the SDK's C++ headers on its own.
  const env = {
    ...process.env,
    MACOSX_DEPLOYMENT_TARGET: MACOS_MIN,
    CC: '/usr/bin/clang',
    CXX: '/usr/bin/clang++',
    CFLAGS: `${flags} -O2 -fvisibility=hidden`,
    CXXFLAGS: `${flags} -isystem ${sdk}/usr/include/c++/v1 -O2 -std=c++17 -fvisibility=hidden`,
    LDFLAGS: flags
  };
  const cross = hostBuild
    ? [`--host=${CLANG_ARCH[arch]}-apple-darwin`, `--with-cross-build=${hostBuild}`]
    : [];
  console.log(`\n🔨 ICU ${ICU_VERSION} for ${arch}${hostBuild ? ' (cross-built)' : ''}`);
  await $`${join(source, 'runConfigureICU')} MacOSX --prefix=${prefix} --enable-static --disable-shared --with-data-packaging=static --disable-tests --disable-samples --disable-extras ${cross}`
    .cwd(build)
    .env(env)
    .quiet();
  await $`make -j${navigator.hardwareConcurrency}`.cwd(build).env(env).quiet();
  await $`make install`.cwd(build).env(env).quiet();
  return build;
}

async function bunRuntime(version: string, arch: MasArch, dir: string): Promise<string> {
  const name = BUN_ZIP[arch];
  const base = `https://github.com/oven-sh/bun/releases/download/bun-v${version}`;
  const zip = join(dir, `${name}.zip`);
  const sums = join(dir, 'SHASUMS256.txt');
  console.log(`\n⬇️  Bun ${version} runtime for ${arch}`);
  await download(`${base}/${name}.zip`, zip);
  await download(`${base}/SHASUMS256.txt`, sums);
  const expected = readFileSync(sums, 'utf-8')
    .split('\n')
    .find((line) => line.endsWith(`  ${name}.zip`))
    ?.split(' ')[0];
  if (!expected || sha(zip, 'sha256') !== expected)
    throw new Error(`${zip} has the wrong SHA-256.`);
  await $`unzip -q -o ${zip} -d ${dir}`;
  return join(dir, name, 'bun');
}

/** The library: ICU's versioned functions, exported only under the new names Bun imports. */
async function linkLibrary(arch: MasArch, imports: string[], dir: string): Promise<string> {
  const icu = join(CACHE, `icu-${ICU_VERSION}`, arch, 'lib');
  const aliases = imports.map((name) => `${name}_${ICU_MAJOR} ${renamedIcuSymbol(name)}`);
  writeFileSync(join(dir, 'aliases.txt'), `${aliases.join('\n')}\n`);
  writeFileSync(join(dir, 'exports.txt'), `${imports.map(renamedIcuSymbol).join('\n')}\n`);
  const keep = imports.map((name) => `-Wl,-u,${name}_${ICU_MAJOR}`);
  const library = join(dir, ICU_LIBRARY);
  await $`/usr/bin/clang++ -dynamiclib ${await targetFlags(arch)} -o ${library} -install_name ${INSTALL_NAME} ${keep} ${join(icu, 'libicui18n.a')} ${join(icu, 'libicuuc.a')} ${join(icu, 'libicudata.a')} -Wl,-alias_list,${join(dir, 'aliases.txt')} -Wl,-exported_symbols_list,${join(dir, 'exports.txt')} -Wl,-dead_strip -Wl,-x`.quiet();
  return library;
}

/** Fails unless the patched runtime has no trace of Apple's ICU and binds every import to ours. */
export async function checkPatched(runtime: string, importCount: number): Promise<void> {
  const linked = await $`otool -L ${runtime}`.quiet().text();
  if (linked.includes(SYSTEM_ICU)) throw new Error(`${runtime} still links ${SYSTEM_ICU}.`);
  const nm = await $`nm -m -u ${runtime}`.quiet().text();
  const plain = plainIcuImports(await $`nm -u ${runtime}`.quiet().text());
  if (plain.length > 0) {
    throw new Error(`Plain ICU names are left: ${plain.slice(0, 5).join(', ')}`);
  }
  const ours = nm
    .split('\n')
    .filter((line) => line.includes(`(from ${ICU_LIBRARY.replace(/\.dylib$/, '')})`));
  if (ours.length !== importCount) {
    throw new Error(`${ours.length} imports bind to ${ICU_LIBRARY}, not ${importCount}.`);
  }
}

async function patchRuntime(version: string, arch: MasArch): Promise<void> {
  const out = masIcuDir(version, arch);
  if (existsSync(masRuntime(version, arch)) && existsSync(masIcuLibrary(version, arch))) {
    console.log(`\n✅ ${arch}: ${out} (already built)`);
    return;
  }
  const work = join(out, 'work');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const stock = await bunRuntime(version, arch, work);
  const imports = systemIcuImports(await $`nm -m -u ${stock}`.quiet().text());
  if (imports.length === 0) throw new Error(`Bun ${version} for ${arch} imports nothing from ICU.`);
  console.log(`\n🔗 ${ICU_LIBRARY} for ${arch} (${imports.length} functions)`);
  const library = await linkLibrary(arch, imports, work);

  console.log(`\n🩹 Renaming Bun's ICU imports (${arch})`);
  const runtime = join(work, 'bun');
  copyFileSync(stock, runtime);
  await $`codesign --remove-signature ${runtime}`.quiet();
  const bytes = new Uint8Array(readFileSync(runtime));
  const renamed = renameImports(bytes, new Map(imports.map((n) => [n, renamedIcuSymbol(n)])));
  writeFileSync(runtime, bytes);
  await $`install_name_tool -change ${SYSTEM_ICU} ${INSTALL_NAME} ${runtime}`.quiet();
  await checkPatched(runtime, imports.length);

  // The layout the runtime expects: the library one folder up, in Frameworks.
  mkdirSync(join(out, 'MacOS'), { recursive: true });
  mkdirSync(join(out, 'Frameworks'), { recursive: true });
  copyFileSync(runtime, join(out, 'MacOS', 'bun'));
  copyFileSync(library, join(out, 'Frameworks', ICU_LIBRARY));
  await $`codesign --force --sign - ${join(out, 'Frameworks', ICU_LIBRARY)}`.quiet();
  await $`codesign --force --sign - ${join(out, 'MacOS', 'bun')}`.quiet();

  if (arch === hostArch()) {
    const date =
      await $`${join(out, 'MacOS', 'bun')} -e ${'console.log(new Intl.DateTimeFormat("uk",{dateStyle:"full",timeZone:"UTC"}).format(0))'}`.text();
    console.log(`  -> runs: ${date.trim()}`);
  }
  console.log(
    `\n✅ ${arch}: ${renamed.fixups} imports renamed\n   ${masRuntime(version, arch)}\n   ${masIcuLibrary(version, arch)}`
  );
}

function hostArch(): MasArch {
  return process.arch === 'arm64' ? 'arm64' : 'x64';
}

async function main(): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('The Mac App Store build runs on macOS only.');
  const i = process.argv.indexOf('--arch');
  const wanted = i === -1 ? 'arm64' : process.argv[i + 1];
  if (wanted !== 'arm64' && wanted !== 'x64' && wanted !== 'universal') {
    throw new Error(`--arch takes arm64, x64 or universal, not ${wanted}.`);
  }
  const arches: MasArch[] = wanted === 'universal' ? ['arm64', 'x64'] : [wanted];
  const host = hostArch();
  const hostBuild = await buildIcu(host, null);
  for (const arch of arches) {
    if (arch !== host) await buildIcu(arch, hostBuild);
    await patchRuntime(Bun.version, arch);
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

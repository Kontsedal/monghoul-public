/**
 * Build, sign and pack the Mac App Store app.
 *
 * ```sh
 * bun run scripts/release/mas-pack.ts --profile <path>   # universal .app → signed .pkg for App Store Connect
 * bun run scripts/release/mas-pack.ts --local --arch arm64   # a sandboxed .app signed with the Developer ID
 * bun run scripts/release/mas-pack.ts --skip-build --profile <path>   # sign and pack the last build again
 * bun run scripts/release/mas-pack.ts --build-number 2.0.101 --profile <path>   # a second upload of one version
 * ```
 *
 * The provisioning profile is not in the repository. A store build takes it from `--profile <path>`
 * or from the `MAS_PROVISIONING_PROFILE` environment variable, as the identities come from
 * `MAS_APP_IDENTITY` and `MAS_INSTALLER_IDENTITY`. A local build needs none.
 *
 * The steps, in order:
 *
 * 1. Load `.env.prod` and build the sidecar for each architecture, with the Bun runtime
 *    `mas-icu.ts` patched off Apple's ICU (App Review refuses `libicucore`; run that script first).
 *    A universal build joins the two with `lipo`, because the store takes one build per version
 *    and Tauri's `universal-apple-darwin` target looks for `binaries/server-universal-apple-darwin`.
 * 2. `tauri build` with `--features mas` and `--no-default-features` (no updater plugin, see
 *    `src-tauri/src/mas.rs`), `tauri.appstore.conf.json` and `--no-sign`.
 * 3. Copy the `.app` to `target/mas/`, set three Info.plist keys, add the provisioning profile and
 *    put `mas-icu.ts`'s ICU library in `Contents/Frameworks`, where the sidecar loads it.
 * 4. Sign the ICU library, the sidecar with `mas.sidecar.plist`, then the app with
 *    `mas.app.plist`. Tauri does not sign, because its bundler would give the sidecar the app's
 *    entitlements, and a helper that inherits the sandbox may carry `app-sandbox` and `inherit`
 *    only.
 * 5. Check the result, then `productbuild` a signed installer package.
 *
 * `--local` signs with the Developer ID Application identity, adds no profile and no
 * application-identifier, and stops before the package. That build runs on this Mac, in the
 * sandbox, before the App Store certificates exist.
 *
 * Upload the package with Apple's Transporter app.
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { $ } from 'bun';
import { loadEnvFile } from '../lib/envFile';
import { plainIcuImports } from '../lib/release/machoImports';
import { ICU_LIBRARY, type MasArch, masIcuLibrary, masRuntime } from './mas-icu';

const ROOT = join(import.meta.dir, '..', '..');
const TAURI_DIR = join(ROOT, 'src-tauri');
const STORE_CONFIG = join(TAURI_DIR, 'tauri.appstore.conf.json');
const APP_ENTITLEMENTS = join(TAURI_DIR, 'entitlements', 'mas.app.plist');
const SIDECAR_ENTITLEMENTS = join(TAURI_DIR, 'entitlements', 'mas.sidecar.plist');
const OUT_DIR = join(TAURI_DIR, 'target', 'mas');
const BUNDLE_ID = 'com.monghoul.app';
const CATEGORY = 'public.app-category.developer-tools';

type Arch = 'arm64' | 'x64' | 'universal';

const RUST_TARGETS: Record<Arch, string> = {
  arm64: 'aarch64-apple-darwin',
  x64: 'x86_64-apple-darwin',
  universal: 'universal-apple-darwin'
};

/** The `build-server.ts` target for each single architecture. */
const SIDECAR_KEYS: Record<Exclude<Arch, 'universal'>, string> = {
  arm64: 'mac-arm64',
  x64: 'mac-x64'
};

/** The certificate names each signing step takes, the current name first. */
export const STORE_APP_IDENTITY = ['Apple Distribution', '3rd Party Mac Developer Application'];
export const STORE_INSTALLER_IDENTITY = [
  '3rd Party Mac Developer Installer',
  'Mac Installer Distribution'
];
export const LOCAL_APP_IDENTITY = ['Developer ID Application'];

/**
 * Strings that only the updater plugin puts in the host binary. A website build carries both, so
 * finding one in a store build means the `mas` build kept the updater.
 */
export const UPDATER_MARKERS = ['tauri_plugin_updater', 'tauri-plugin-updater'];

/**
 * Apple's ICU library. App Review refuses a binary that calls it: its ICU functions are non-public
 * API (2026-11-12). Bun links it on macOS for `Intl`.
 */
export const SYSTEM_ICU = '/usr/lib/libicucore.A.dylib';

/** The environment variable that names the provisioning profile when `--profile` is not given. */
export const PROFILE_ENV = 'MAS_PROVISIONING_PROFILE';

/** The profile path from `--profile <path>`, else from `MAS_PROVISIONING_PROFILE`, else null. */
export function profilePath(
  argv: string[],
  env: Record<string, string | undefined>
): string | null {
  const i = argv.indexOf('--profile');
  const fromArg = i === -1 ? undefined : argv[i + 1];
  if (fromArg && !fromArg.startsWith('--')) return fromArg;
  return env[PROFILE_ENV] || null;
}

/** Whether `otool -L` output lists Apple's ICU library. */
export function linksSystemIcu(otoolOutput: string): boolean {
  return otoolOutput.split('\n').some((line) => line.trim().startsWith(`${SYSTEM_ICU} `));
}

/** The quoted names in the output of `security find-identity -v`. */
export function identityNames(output: string): string[] {
  return [...output.matchAll(/^\s*\d+\)\s+[0-9A-F]{40}\s+"([^"]+)"/gm)].map(
    (match) => match[1] as string
  );
}

/** The first name that starts with one of the prefixes, tried in prefix order. */
export function pickIdentity(names: string[], prefixes: string[]): string | null {
  for (const prefix of prefixes) {
    const found = names.find((name) => name.startsWith(`${prefix}:`));
    if (found) return found;
  }
  return null;
}

/** `Apple Distribution: Example Dev (ABCDE12345)` → `ABCDE12345`. */
export function teamId(identity: string): string | null {
  return /\(([A-Z0-9]{10})\)$/.exec(identity)?.[1] ?? null;
}

/**
 * A CFBundleVersion App Store Connect takes for a Mac app: one to THREE whole numbers, separated
 * by dots (90257). iOS takes four; macOS does not.
 */
export function isBuildNumber(value: string): boolean {
  return /^\d+(\.\d+){0,2}$/.test(value);
}

/** The entitlement keys of a signed file, from `codesign -d --entitlements - --xml`. */
export function entitlementKeys(xml: string): string[] {
  return [...xml.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1] as string).sort();
}

function fail(message: string): never {
  console.error(`❌ ${message}`);
  process.exit(1);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function findIdentity(prefixes: string[], envName: string): Promise<string> {
  const fromEnv = process.env[envName];
  if (fromEnv) return fromEnv;
  const names = identityNames(await $`security find-identity -v`.quiet().text());
  return (
    pickIdentity(names, prefixes) ??
    fail(`No "${prefixes.join('" or "')}" identity in the keychain. Set ${envName} to choose one.`)
  );
}

function chipsOf(arch: Arch): MasArch[] {
  return arch === 'universal' ? ['arm64', 'x64'] : [arch];
}

async function buildSidecars(arch: Arch): Promise<void> {
  for (const one of chipsOf(arch)) {
    console.log(`\n🏗️  Building the sidecar (${SIDECAR_KEYS[one]})...`);
    const runtime = masRuntime(Bun.version, one);
    await $`bun run scripts/release/build-server.ts ${SIDECAR_KEYS[one]} --release`
      .cwd(ROOT)
      .env({ ...process.env, MONGHOUL_BUN_EXECUTABLE: runtime });
  }
  if (arch !== 'universal') return;
  const bin = join(TAURI_DIR, 'binaries');
  await $`lipo -create -output ${join(bin, 'server-universal-apple-darwin')} ${join(bin, 'server-aarch64-apple-darwin')} ${join(bin, 'server-x86_64-apple-darwin')}`;
  console.log('  -> Joined both sidecars into server-universal-apple-darwin');
}

async function buildApp(arch: Arch): Promise<void> {
  console.log(`\n🏗️  Building the store app (${RUST_TARGETS[arch]})...`);
  const tauri = Bun.spawn(
    [
      'bunx',
      'tauri',
      'build',
      '--target',
      RUST_TARGETS[arch],
      '--bundles',
      'app',
      '--no-sign',
      '--config',
      STORE_CONFIG,
      '--features',
      'mas',
      '--',
      '--no-default-features'
    ],
    { cwd: ROOT, env: process.env, stdout: 'inherit', stderr: 'inherit' }
  );
  if ((await tauri.exited) !== 0) fail('The Tauri build failed.');
}

/** Sets a key, or adds it when the file does not have it yet. */
async function plistSet(file: string, key: string, type: string, value: string): Promise<void> {
  const set = await $`/usr/libexec/PlistBuddy -c ${`Set :${key} ${value}`} ${file}`
    .quiet()
    .nothrow();
  if (set.exitCode !== 0) {
    await $`/usr/libexec/PlistBuddy -c ${`Add :${key} ${type} ${value}`} ${file}`.quiet();
  }
}

async function plistRead(file: string, key: string): Promise<string> {
  return (await $`/usr/libexec/PlistBuddy -c ${`Print :${key}`} ${file}`.quiet().text()).trim();
}

/** Copies the profile into the app, after it checks that the profile is for this team and app. */
async function addProfile(app: string, profile: string, team: string): Promise<void> {
  if (!existsSync(profile)) fail(`No provisioning profile at ${profile}.`);
  const decoded = join(OUT_DIR, 'profile.plist');
  await $`security cms -D -i ${profile} -o ${decoded}`.quiet();
  const appId = await plistRead(decoded, 'Entitlements:com.apple.application-identifier');
  if (appId !== `${team}.${BUNDLE_ID}`) {
    fail(`The profile is for ${appId}, and this build signs ${team}.${BUNDLE_ID}.`);
  }
  await $`cp ${profile} ${join(app, 'Contents', 'embedded.provisionprofile')}`;
  console.log(`  -> Added the provisioning profile for ${appId}`);
}

/** The app entitlements, plus the two keys a store build needs that a local build must not have. */
async function storeEntitlements(team: string): Promise<string> {
  const out = join(OUT_DIR, 'mas.app.store.plist');
  await $`cp ${APP_ENTITLEMENTS} ${out}`;
  await plistSet(out, 'com.apple.application-identifier', 'string', `${team}.${BUNDLE_ID}`);
  await plistSet(out, 'com.apple.developer.team-identifier', 'string', team);
  return out;
}

async function check(app: string, store: boolean): Promise<void> {
  await $`codesign --verify --deep --strict ${app}`.quiet();

  const sidecar = join(app, 'Contents', 'MacOS', 'server');
  if (store && linksSystemIcu(await $`otool -L ${sidecar}`.quiet().text())) {
    fail(
      `The sidecar links ${SYSTEM_ICU}, whose ICU functions App Review refuses as non-public API. Build it with the runtime from scripts/release/mas-icu.ts.`
    );
  }
  const plain = plainIcuImports(await $`nm -u ${sidecar}`.quiet().text());
  if (store && plain.length > 0) {
    fail(`The sidecar still imports ICU under plain names: ${plain.slice(0, 5).join(', ')}.`);
  }
  if (!existsSync(join(app, 'Contents', 'Frameworks', ICU_LIBRARY))) {
    fail(`Contents/Frameworks/${ICU_LIBRARY} is missing, and the sidecar cannot start without it.`);
  }
  const sidecarXml = await $`codesign -d --entitlements - --xml ${sidecar}`.quiet().text();
  const sidecarKeys = entitlementKeys(sidecarXml).join(', ');
  const expected = 'com.apple.security.app-sandbox, com.apple.security.inherit';
  if (sidecarKeys !== expected) fail(`The sidecar has the entitlements ${sidecarKeys}.`);

  const host = readFileSync(join(app, 'Contents', 'MacOS', 'monghoul'));
  const marker = UPDATER_MARKERS.find((text) => host.includes(text));
  if (marker) fail(`The host binary contains "${marker}", so the updater is still in the build.`);

  const quarantined = (await $`find ${app} -xattrname com.apple.quarantine`.quiet().text()).trim();
  if (quarantined) fail(`These files carry com.apple.quarantine:\n${quarantined}`);

  console.log(
    '  -> Signature valid, sidecar entitlements exact, no updater, no quarantine, no Apple ICU'
  );
}

/** The ICU library of `mas-icu.ts` in Contents/Frameworks: one chip's, or both joined. */
async function addIcuLibrary(app: string, arch: Arch): Promise<void> {
  const frameworks = join(app, 'Contents', 'Frameworks');
  mkdirSync(frameworks, { recursive: true });
  const to = join(frameworks, ICU_LIBRARY);
  const parts = chipsOf(arch).map((one) => masIcuLibrary(Bun.version, one));
  await $`lipo -create -output ${to} ${parts}`.quiet();
  console.log(`  -> Added Contents/Frameworks/${ICU_LIBRARY}`);
}

async function main(): Promise<void> {
  if (process.platform !== 'darwin') fail('The Mac App Store build runs on macOS only.');

  const local = process.argv.includes('--local');
  const skipBuild = process.argv.includes('--skip-build');
  const arch = (arg('--arch') ?? 'universal') as Arch;
  if (!(arch in RUST_TARGETS)) fail(`--arch takes arm64, x64 or universal, not ${arch}.`);
  const buildNumber = arg('--build-number');
  if (buildNumber !== undefined && !isBuildNumber(buildNumber)) {
    fail(`--build-number ${buildNumber} is not one to three whole numbers separated by dots.`);
  }

  const version: string = JSON.parse(
    readFileSync(join(TAURI_DIR, 'tauri.conf.json'), 'utf-8')
  ).version;
  const appIdentity = await findIdentity(
    local ? LOCAL_APP_IDENTITY : STORE_APP_IDENTITY,
    'MAS_APP_IDENTITY'
  );
  const team = teamId(appIdentity) ?? fail(`No team id in the identity "${appIdentity}".`);
  const installerIdentity = local
    ? null
    : await findIdentity(STORE_INSTALLER_IDENTITY, 'MAS_INSTALLER_IDENTITY');
  // Asked before the build, so a missing profile does not cost a full build.
  const profile = local
    ? null
    : (profilePath(process.argv, process.env) ??
      fail(
        `No provisioning profile. Pass --profile <path> or set ${PROFILE_ENV}. Download the Mac App Store profile for ${BUNDLE_ID} from the developer portal, and keep it outside the repository.`
      ));
  if (profile && !existsSync(profile)) fail(`No provisioning profile at ${profile}.`);

  console.log(`\n🍎 Mac App Store build ${version} (${arch}${local ? ', local' : ''})`);
  console.log(`   App:       ${appIdentity}`);
  if (installerIdentity) console.log(`   Installer: ${installerIdentity}`);

  for (const one of chipsOf(arch)) {
    if (!existsSync(masRuntime(Bun.version, one)) || !existsSync(masIcuLibrary(Bun.version, one))) {
      fail(
        `No ICU-patched Bun ${Bun.version} for ${one}. Run: bun run scripts/release/mas-icu.ts --arch ${arch}`
      );
    }
  }

  if (!skipBuild) {
    loadEnvFile(join(ROOT, '.env.prod'));
    await buildSidecars(arch);
    await buildApp(arch);
  }

  const built = join(
    TAURI_DIR,
    'target',
    RUST_TARGETS[arch],
    'release',
    'bundle',
    'macos',
    'Monghoul.app'
  );
  if (!existsSync(built)) fail(`No app at ${built}. Build it first, without --skip-build.`);

  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  const app = join(OUT_DIR, 'Monghoul.app');
  await $`ditto ${built} ${app}`;

  console.log('\n📝 Preparing the bundle...');
  const infoPlist = join(app, 'Contents', 'Info.plist');
  await plistSet(infoPlist, 'LSApplicationCategoryType', 'string', CATEGORY);
  // TLS and the AES key for the secrets at rest are standard encryption, which is exempt.
  await plistSet(infoPlist, 'ITSAppUsesNonExemptEncryption', 'bool', 'false');
  if (buildNumber) await plistSet(infoPlist, 'CFBundleVersion', 'string', buildNumber);
  if (profile) await addProfile(app, profile, team);
  await addIcuLibrary(app, arch);

  // A file downloaded with a browser, such as the profile, carries com.apple.quarantine, and App
  // Store Connect refuses a package that holds one (91109). `xattr -c` cannot remove every
  // attribute (com.apple.provenance stays), so it may fail; `check` looks for quarantine itself.
  await $`xattr -cr ${app}`.quiet().nothrow();

  console.log('\n🔏 Signing...');
  const library = join(app, 'Contents', 'Frameworks', ICU_LIBRARY);
  await $`codesign --force --sign ${appIdentity} ${library}`.quiet();
  const sidecar = join(app, 'Contents', 'MacOS', 'server');
  await $`codesign --force --sign ${appIdentity} --entitlements ${SIDECAR_ENTITLEMENTS} ${sidecar}`.quiet();
  const entitlements = local ? APP_ENTITLEMENTS : await storeEntitlements(team);
  await $`codesign --force --sign ${appIdentity} --entitlements ${entitlements} ${app}`.quiet();
  await check(app, !local);

  if (!installerIdentity) {
    console.log(`\n✅ Local build: ${app}`);
    console.log('   Run it from a shell to see its log: Monghoul.app/Contents/MacOS/monghoul');
    return;
  }

  console.log('\n📦 Packing...');
  const build = await plistRead(infoPlist, 'CFBundleVersion');
  const pkg = join(OUT_DIR, `Monghoul-${version}-${build}.pkg`);
  await $`productbuild --component ${app} /Applications --sign ${installerIdentity} ${pkg}`.quiet();
  await $`pkgutil --check-signature ${pkg}`.quiet();
  console.log(`\n✅ ${pkg}`);
  console.log('   Upload it with the Transporter app.');
}

if (import.meta.main) await main();

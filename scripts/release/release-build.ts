#!/usr/bin/env bun
import { createHash, randomBytes } from 'node:crypto';
/**
 * Build one release leg, smoke-test the packed sidecar, and optionally collect the release files.
 * It uploads nothing.
 *
 * ```sh
 * bun run release:build                                   # this machine's target
 * bun run release:build -- --target mac-x64               # one macOS chip
 * bun run release:build -- --out dist/release             # also collect the release files
 * bun run release:build -- --mac-signing adhoc            # macOS with no Apple account
 * bun run release:build -- --out dist/release --sign-updates-later --hashes dist/hashes/win.json
 * ```
 *
 * Keys come from the env (`.env.prod` outside CI); a build without them stops before it starts.
 *
 * `--sign-updates-later` keeps the updater key out of the build, which runs dependency code. A
 * throwaway key signs the build, the leg drops its updater `.sig` and writes the SHA-256 of its
 * updater file to `--hashes`. `release-sign-updates.ts` then signs that file with the real key.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { $ } from 'bun';
import { loadEnvFile } from '../lib/envFile';
import {
  BUILD_HOST,
  buildEnv,
  collectRules,
  isAdhocSignature,
  legUpdaterAssets,
  MAC_RUST_TARGETS,
  macAppChecks,
  missingSigningEnv,
  packedSidecars,
  parseMacSigning,
  patchelfProblem,
  planCollect,
  tauriBundles,
  tauriSigningArgs
} from '../lib/release/releaseBuild';
import { BUILD_TARGETS, type BuildTarget } from '../lib/release/releaseDraft';

const ROOT = join(import.meta.dir, '..', '..');
const TAURI_DIR = join(ROOT, 'src-tauri');

function fail(message: string): never {
  console.error(`\n❌ ${message}`);
  process.exit(1);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  if (i === -1) return undefined;
  const value = process.argv[i + 1];
  if (!value || value.startsWith('--')) fail(`${name} needs a value.`);
  return value;
}

function hostTarget(): BuildTarget {
  const found = BUILD_TARGETS.find(
    (t) => BUILD_HOST[t].platform === process.platform && BUILD_HOST[t].arch === process.arch
  );
  if (!found) fail(`No release target builds on ${process.platform}/${process.arch}.`);
  return found;
}

function bundleDir(target: BuildTarget): string {
  const rustTarget = MAC_RUST_TARGETS[target];
  return rustTarget
    ? join(TAURI_DIR, 'target', rustTarget, 'release', 'bundle')
    : join(TAURI_DIR, 'target', 'release', 'bundle');
}

type Env = Record<string, string | undefined>;

async function run(command: string[], env: Env = process.env): Promise<void> {
  const proc = Bun.spawn(command, {
    cwd: ROOT,
    env,
    stdout: 'inherit',
    stderr: 'inherit'
  });
  const code = await proc.exited;
  if (code !== 0) fail(`${command.join(' ')} exited ${code}.`);
}

/** Install a missing target into the toolchain `rust-toolchain.toml` pins. */
async function ensureRustTarget(rustTarget: string): Promise<void> {
  const active = await $`rustup show active-toolchain`.cwd(TAURI_DIR).nothrow().quiet().text();
  const toolchain = active.trim().split(/\s+/)[0];
  if (!toolchain) {
    console.log('⚠️  rustup is not on PATH, so the Rust target check is skipped.');
    return;
  }
  const installed = await $`rustup target list --installed --toolchain ${toolchain}`
    .cwd(TAURI_DIR)
    .text();
  if (installed.split('\n').some((line) => line.trim() === rustTarget)) return;
  console.log(`🦀 Installing Rust target ${rustTarget} for ${toolchain}...`);
  await $`rustup target add ${rustTarget} --toolchain ${toolchain}`.cwd(TAURI_DIR);
}

/** Tauri caches `AppRun` as 0770, which firejail (AppImageHub's test) refuses. True if changed. */
function fixCachedAppRun(): boolean {
  const cached = join(homedir(), '.cache/tauri/AppRun-x86_64');
  if (!existsSync(cached) || (statSync(cached).mode & 0o777) === 0o755) return false;
  chmodSync(cached, 0o755);
  console.log('🔧 Set the cached AppRun to 0755 (Tauri writes it 0770)');
  return true;
}

/** The system's `patchelf`, which linuxdeploy takes from `PATCHELF`. Stops on one that cannot do it. */
function systemPatchelf(): string {
  const path = Bun.which('patchelf');
  const version = path ? Bun.spawnSync([path, '--version']).stdout.toString() : '';
  const problem = patchelfProblem(path, version);
  if (!path || problem) fail(problem ?? 'patchelf is missing.');
  return path;
}

async function main(): Promise<void> {
  const target = (arg('--target') ?? hostTarget()) as BuildTarget;
  if (!BUILD_TARGETS.includes(target))
    fail(`Unknown --target ${target}. Use ${BUILD_TARGETS.join(', ')}.`);
  const host = BUILD_HOST[target];
  if (host.platform !== process.platform)
    fail(`${target} builds on ${host.platform}, not ${process.platform}.`);
  const outArg = arg('--out');
  const out = outArg && (isAbsolute(outArg) ? outArg : join(ROOT, outArg));
  const version: string = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

  const envFile = join(ROOT, '.env.prod');
  if (!process.env['CI'] && existsSync(envFile)) {
    console.log('📦 Loading .env.prod');
    loadEnvFile(envFile);
  }
  let macSigning: ReturnType<typeof parseMacSigning>;
  try {
    macSigning = parseMacSigning(arg('--mac-signing'));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const later = process.argv.includes('--sign-updates-later');
  const hashesArg = arg('--hashes');
  if (later && (!out || !hashesArg)) fail('--sign-updates-later needs --out and --hashes.');
  if (later && process.env['TAURI_SIGNING_PRIVATE_KEY']) {
    fail(
      '--sign-updates-later keeps the updater key out of the build: unset TAURI_SIGNING_PRIVATE_KEY.'
    );
  }
  const missing = missingSigningEnv(target, macSigning, process.env, later);
  if (missing.length > 0) fail(`A release build of ${target} needs: ${missing.join(', ')}.`);
  const env = {
    ...buildEnv(target, macSigning, process.env),
    ...(later ? await throwawayKey() : {})
  };

  const signing = target.startsWith('mac-') ? `, macOS signing ${macSigning}` : '';
  const appImageEnv: Env = target === 'linux-x64' ? { PATCHELF: systemPatchelf() } : {};
  console.log(`\n🚀 Building ${version} for ${target}${signing}\n`);
  const rustTarget = MAC_RUST_TARGETS[target];
  if (rustTarget) await ensureRustTarget(rustTarget);
  const bundle = bundleDir(target);
  rmSync(bundle, { recursive: true, force: true });

  await run(['bun', 'run', 'scripts/release/build-server.ts', target, '--release'], env);

  // No FUSE for linuxdeploy; stripping breaks the Bun sidecar.
  const tauriEnv = { ...env, ...appImageEnv, APPIMAGE_EXTRACT_AND_RUN: '1', NO_STRIP: 'true' };
  const tauri = ['bun', 'x', 'tauri', 'build', '--bundles', tauriBundles(target, version)];
  if (rustTarget) tauri.push('--target', rustTarget);
  tauri.push(...tauriSigningArgs(target, macSigning));
  if (target === 'linux-x64') fixCachedAppRun();
  await run(tauri, tauriEnv);
  // A first build on a clean machine downloads AppRun during the build, with the wrong mode.
  if (target === 'linux-x64' && fixCachedAppRun()) {
    for (const dir of ['appimage', 'appimage_deb']) {
      rmSync(join(bundle, dir), { recursive: true, force: true });
    }
    await run(['bun', 'x', 'tauri', 'build', '--bundles', 'appimage'], tauriEnv);
  }

  await checkMacApp(macAppChecks(target, macSigning), join(bundle, 'macos/Monghoul.app'));
  await smoke(target, bundle);
  if (out) collect(target, version, bundle, out);
  if (later && out && hashesArg) {
    const hashes = isAbsolute(hashesArg) ? hashesArg : join(ROOT, hashesArg);
    dropUpdaterSignatures(target, version, out, hashes);
  }
  console.log(`\n✅ ${target} ${version} built${out ? ` and collected in ${out}` : ''}.`);
}

/** Runs the checks `macAppChecks` names on the built app. */
async function checkMacApp(checks: ReturnType<typeof macAppChecks>, app: string): Promise<void> {
  if (checks.includes('gatekeeper')) {
    console.log('\n🍎 Checking that Gatekeeper accepts the notarized app...');
    await run(['spctl', '--assess', '--type', 'execute', '-vv', app]);
  }
  if (checks.includes('adhoc-signature')) {
    console.log('\n🍎 Checking the ad-hoc signature of the app and everything in it...');
    await run(['codesign', '--verify', '--deep', '--strict', '--verbose=2', app]);
    const display = Bun.spawnSync(['codesign', '-dv', app], { stdout: 'pipe', stderr: 'pipe' });
    const text = `${display.stdout.toString()}${display.stderr.toString()}`;
    if (!isAdhocSignature(text)) fail(`The app is not ad-hoc signed:\n${text}`);
  }
}

/** Start the packed sidecar; a macOS build for the other chip skips it and CI covers it. */
async function smoke(target: BuildTarget, bundle: string): Promise<void> {
  if (BUILD_HOST[target].arch !== process.arch) {
    const message = `${target} cannot run on this ${process.arch} machine, so its smoke test cannot run.`;
    if (process.env['CI']) fail(message);
    console.log(`\n⚠️  ${message}`);
    return;
  }
  for (const sidecar of packedSidecars(target)) {
    const binary = join(bundle, sidecar);
    console.log(`\n🔥 Smoke-testing ${binary}...`);
    await run(['bun', 'run', 'scripts/release/smoke-packaged.ts', '--binary', binary]);
  }
}

/**
 * A key made for this build only, so `tauri build` can make its updater files. Their signatures
 * are thrown away: `release-sign-updates.ts` signs the files again with the real key.
 */
async function throwawayKey(): Promise<Record<string, string>> {
  const dir = mkdtempSync(join(tmpdir(), 'monghoul-throwaway-key-'));
  const password = randomBytes(24).toString('hex');
  const file = join(dir, 'throwaway.key');
  await run(['bun', 'x', 'tauri', 'signer', 'generate', '--ci', '-p', password, '-w', file]);
  const key = readFileSync(file, 'utf8').trim();
  rmSync(dir, { recursive: true, force: true });
  console.log('🔑 A throwaway key signs this build. The updater files are signed later.');
  return { TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password };
}

/** Deletes the leg's throwaway updater signature, and records the SHA-256 of its updater file. */
function dropUpdaterSignatures(
  target: BuildTarget,
  version: string,
  out: string,
  hashes: string
): void {
  const list: Record<string, string> = {};
  for (const name of legUpdaterAssets(target, version)) {
    list[name] = createHash('sha256')
      .update(readFileSync(join(out, name)))
      .digest('hex');
    rmSync(join(out, `${name}.sig`), { force: true });
    console.log(`  ${name}: sha256 ${list[name]}, its throwaway .sig removed`);
  }
  mkdirSync(dirname(hashes), { recursive: true });
  writeFileSync(hashes, `${JSON.stringify(list, null, 2)}\n`);
}

/** Copies this leg's release files into `out` under their release names. */
function collect(target: BuildTarget, version: string, bundle: string, out: string): void {
  const rules = collectRules(target, version);
  const listing: Record<string, string[]> = {};
  for (const dir of new Set(rules.map((rule) => rule.dir))) {
    const path = join(bundle, dir);
    listing[dir] = existsSync(path)
      ? readdirSync(path, { withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => e.name)
      : [];
  }
  const { copies, problems } = planCollect(rules, listing);
  if (problems.length > 0) fail(`The bundle is not complete:\n  ${problems.join('\n  ')}`);
  mkdirSync(out, { recursive: true });
  console.log(`\n📋 Release files in ${out}`);
  for (const { from, to } of copies) {
    copyFileSync(join(bundle, from), join(out, to));
    const megabytes = (statSync(join(out, to)).size / 1024 / 1024).toFixed(1);
    console.log(`  ${to} (${megabytes} MB)`);
  }
}

if (import.meta.main) await main();

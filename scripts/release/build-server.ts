/**
 * Build the Bun sidecar binary for the current platform.
 *
 * Usage:
 *   bun run scripts/release/build-server.ts            # current platform
 *   bun run scripts/release/build-server.ts --all      # all supported targets
 *   bun run scripts/release/build-server.ts --postgresql-harness [target|--all]
 *   bun run scripts/release/build-server.ts --clickhouse-harness [target|--all]
 *   bun run scripts/release/build-server.ts --redis-harness [target|--all]
 *   bun run scripts/release/build-server.ts --no-trim  # keep the whole Bun runtime (see `trimFlags`)
 *
 * A harness flag builds `scripts/harness/<engine>/harness.ts` instead, with no telemetry token and
 * no PE patch; one harness flag a run.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { $ } from 'bun';

const ENTRY = 'src/sidecar/index.ts';
/** A packaged-build harness that a harness flag compiles instead of the sidecar. */
interface Harness {
  readonly label: string;
  readonly entry: string;
  readonly outDir: string;
  readonly prefix: string;
}

const HARNESSES: Record<string, Harness> = {
  '--postgresql-harness': {
    label: 'PostgreSQL harness',
    entry: 'scripts/harness/postgresql/harness.ts',
    outDir: resolve('out/harness/postgresql'),
    prefix: 'postgresql-harness'
  },
  '--clickhouse-harness': {
    label: 'ClickHouse harness',
    entry: 'scripts/harness/clickhouse/harness.ts',
    outDir: resolve('out/harness/clickhouse'),
    prefix: 'clickhouse-harness'
  },
  '--redis-harness': {
    label: 'Redis harness',
    entry: 'scripts/harness/redis/harness.ts',
    outDir: resolve('out/harness/redis'),
    prefix: 'redis-harness'
  }
};
const APP_VERSION = JSON.parse(readFileSync(resolve('package.json'), 'utf-8')).version;
const OUT_DIR = resolve('src-tauri/binaries');

// Mapping from Bun compile targets to Tauri target triples.
const TARGETS: Record<string, { bun: string; triple: string; ext: string }> = {
  'win-x64': {
    bun: 'bun-windows-x64',
    triple: 'x86_64-pc-windows-msvc',
    ext: '.exe'
  },
  'mac-arm64': {
    bun: 'bun-darwin-arm64',
    triple: 'aarch64-apple-darwin',
    ext: ''
  },
  'mac-x64': {
    bun: 'bun-darwin-x64',
    triple: 'x86_64-apple-darwin',
    ext: ''
  },
  'linux-x64': {
    bun: 'bun-linux-x64',
    triple: 'x86_64-unknown-linux-gnu',
    ext: ''
  }
};

export function detectCurrentTarget(): string {
  const arch = process.arch; // 'x64' | 'arm64'
  const platform = process.platform; // 'win32' | 'darwin' | 'linux'

  if (platform === 'win32' && arch === 'x64') return 'win-x64';
  if (platform === 'darwin' && arch === 'arm64') return 'mac-arm64';
  if (platform === 'darwin' && arch === 'x64') return 'mac-x64';
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';

  throw new Error(`Unsupported platform: ${platform}-${arch}`);
}

/** The sidecar binary for a target: the `externalBin` file that `tauri-build` looks for. */
export function sidecarFile(key: string): string {
  const target = TARGETS[key];
  if (!target) throw new Error(`Unknown target: ${key}`);
  return resolve(OUT_DIR, `server-${target.triple}${target.ext}`);
}

/**
 * Make the Windows firewall dialog say "Monghoul" with the icon, not "bun", through `rcedit`'s JS
 * API (Wine off Windows). Fatal on a release build, a warning otherwise.
 */
async function patchWindowsPE(exePath: string, isReleaseBuild: boolean) {
  const fail = (reason: string) => {
    if (!isReleaseBuild) {
      console.warn(`  -> ${reason}, skipping PE metadata patch`);
      return;
    }
    console.error(
      [
        '',
        `❌ Refusing to ship a Windows sidecar without its PE metadata: ${reason}`,
        "   Without the patch the binary carries Bun's own metadata, so the Windows",
        '   firewall prompt names "bun" and shows no icon.',
        '   Run `bun install` (rcedit is a devDependency) and rebuild.',
        ''
      ].join('\n')
    );
    process.exit(1);
  };

  try {
    const { rcedit } = await import('rcedit');
    await rcedit(exePath, {
      icon: resolve('src-tauri/icons/icon.ico'),
      'version-string': {
        ProductName: 'Monghoul',
        FileDescription: 'Monghoul Server',
        CompanyName: 'Monghoul',
        InternalFilename: 'monghoul-server',
        OriginalFilename: 'server.exe'
      }
    });
    console.log('  -> PE metadata + icon patched (ProductName: Monghoul)');
  } catch (error) {
    fail(`rcedit failed (${error})`);
  }
}

/**
 * The runtime flags. `--trim` drops Bun's own command line, about 40% of the binary
 * (`.wiki/decisions/sidecar-trim.md`); a user's `node:vm` script is the risk, which the smoke's
 * user-script stage checks. `--no-trim` is for `BUN_BE_BUN=1`. Both builds refuse to autoload a
 * `bunfig.toml` or `.env` from the working directory.
 */
export function trimFlags(argv: readonly string[]): string[] {
  const noAutoload = ['--no-compile-autoload-bunfig', '--no-compile-autoload-dotenv'];
  return argv.includes('--no-trim') ? noAutoload : ['--trim', ...noAutoload];
}

async function buildTarget(key: string, harness: Harness | null = null) {
  const target = TARGETS[key];
  if (!target) throw new Error(`Unknown target: ${key}`);

  const outFile = harness
    ? resolve(harness.outDir, `${harness.prefix}-${target.triple}${target.ext}`)
    : sidecarFile(key);

  console.log(
    `Building ${harness ? `the ${harness.label}` : 'sidecar'} for ${key} (${target.triple})...`
  );

  // Bake env values with --define, as `process.env.X` and `__X__`; a harness bakes none.
  const envKeys = harness ? [] : ['MIXPANEL_TOKEN'];
  const defineArgs: string[] = [
    '--define',
    `process.env.NODE_ENV=${JSON.stringify('production')}`,
    '--define',
    `__APP_VERSION__=${JSON.stringify(APP_VERSION)}`
  ];
  for (const k of envKeys) {
    if (process.env[k]) {
      defineArgs.push('--define', `process.env.${k}=${JSON.stringify(process.env[k])}`);
      defineArgs.push('--define', `__${k}__=${JSON.stringify(process.env[k])}`);
    } else {
      console.warn(`  ⚠️  ${k} not set in environment`);
    }
  }

  // A release build: `CI` or `--release`. It patches the Windows PE (`patchWindowsPE`).
  const isReleaseBuild = Boolean(process.env['CI']) || process.argv.includes('--release');

  // `--minify` and no `--bytecode`: see `.wiki/decisions/boot-critical-path.md`.
  // MONGHOUL_BUN_EXECUTABLE: a runtime to embed instead, such as `mas-icu.ts`'s patched one.
  const runtime = process.env['MONGHOUL_BUN_EXECUTABLE'];
  if (runtime) console.log(`  -> Runtime: ${runtime}`);
  const args = [
    'build',
    '--compile',
    `--target=${target.bun}`,
    ...(runtime ? [`--compile-executable-path=${runtime}`] : []),
    '--minify',
    ...trimFlags(process.argv),
    ...defineArgs,
    '--outfile',
    outFile,
    harness ? harness.entry : ENTRY
  ];
  const proc = Bun.spawn(['bun', ...args], { stdout: 'inherit', stderr: 'inherit' });
  const exitCode = await proc.exited;
  if (exitCode !== 0) throw new Error(`bun build failed with exit code ${exitCode}`);

  console.log(`  -> ${outFile}`);

  // Strip Bun's LC_CODE_SIGNATURE, which codesign cannot replace.
  if (key.startsWith('mac-')) {
    await $`codesign --remove-signature ${outFile}`.quiet();
    console.log('  -> Stripped Bun code signature for macOS codesigning');

    // Ad-hoc sign without an identity, or arm64 kills the unsigned sidecar before the handshake.
    if (!process.env['APPLE_SIGNING_IDENTITY']) {
      await $`codesign --sign - --force ${outFile}`.quiet();
      console.log('  -> Ad-hoc signed: no APPLE_SIGNING_IDENTITY, so this build is local-only');
    }
  }

  // Patch PE metadata on Windows targets so the firewall dialog shows "Monghoul"
  if (target.ext === '.exe' && !harness) {
    await patchWindowsPE(outFile, isReleaseBuild);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const flags = Object.keys(HARNESSES).filter((name) => args.includes(name));
  if (flags.length > 1) {
    // With two flags only the first harness would be built, in silence.
    throw new Error(`Give one harness flag, not ${flags.join(' and ')}.`);
  }
  const flag = flags[0];
  const harness = flag ? (HARNESSES[flag] ?? null) : null;
  const outDir = harness ? harness.outDir : OUT_DIR;
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true });
  }

  if (args.includes('--all')) {
    for (const key of Object.keys(TARGETS)) {
      await buildTarget(key, harness);
    }
  } else {
    // Accept explicit target (e.g. "mac-x64", "win-x64") or auto-detect
    const explicit = args.find((a) => !a.startsWith('-') && TARGETS[a]);
    const current = explicit || detectCurrentTarget();
    await buildTarget(current, harness);
  }

  console.log(harness ? `${harness.label} build complete.` : 'Sidecar build complete.');
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('Build failed:', err);
    process.exit(1);
  });
}

#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
/**
 * Submit a Monghoul version update to winget (microsoft/winget-pkgs), locally.
 *
 * winget only needs the installer at a public URL. Monghoul's installers are published on the
 * public `Kontsedal/monghoul-public` repo, and winget needs no code signing.
 *
 * Usage:
 *   bun run release:winget                       # submit current package.json version
 *   bun run release:winget -- --tag v1.6.1       # submit a specific tag
 *   bun run release:winget -- --dry-run          # build the manifest, do NOT open a PR
 *
 * Token (to open the winget-pkgs PR): uses $WINGET_TOKEN if set, otherwise falls
 * back to `gh auth token`. Needs a token with `public_repo` scope.
 *
 * Tooling: prefers `komac` (cross-platform: `brew install komac`), falls back to
 * `wingetcreate` (Windows only). This submits version *updates*; the very first
 * submission is a one-time bootstrap with `wingetcreate new` or `komac new`
 * (see .wiki/guides/releasing.md -> "Publishing to winget").
 */
import { $ } from 'bun';

const ROOT = join(import.meta.dir, '..', '..');
const PACKAGE_ID = 'Monghoul.Monghoul';
const RELEASES_REPO = 'Kontsedal/monghoul-public';

// Args.
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const tagIdx = args.indexOf('--tag');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
const tag = tagIdx >= 0 ? args[tagIdx + 1]! : `v${pkg.version}`;
const version = tag.replace(/^v/, '');
const installerUrl = `https://github.com/${RELEASES_REPO}/releases/download/${tag}/Monghoul_${version}_x64-setup.exe`;

console.log(`\n📦 winget submit: ${PACKAGE_ID} ${version}${dryRun ? ' (dry run)' : ''}`);
console.log(`   installer: ${installerUrl}\n`);

// Verify the installer is actually published & publicly reachable.
const head = await fetch(installerUrl, { method: 'HEAD', redirect: 'follow' }).catch(() => null);
if (!head?.ok) {
  console.error(`❌ Installer not reachable (HTTP ${head?.status ?? 'no response'}).`);
  console.error(
    `   Publish the ${tag} release on ${RELEASES_REPO} first (e.g. \`bun run release:win\`),`
  );
  console.error(`   and make sure the draft is published (draft assets are not public).`);
  process.exit(1);
}

// Resolve token: $WINGET_TOKEN, else gh auth token.
let token = (process.env['WINGET_TOKEN'] ?? '').trim();
if (!token) {
  try {
    token = (await $`gh auth token`.quiet().text()).trim();
  } catch {
    /* gh not installed / not logged in */
  }
}
if (!token) {
  console.error(
    '❌ No token found. Set $WINGET_TOKEN (PAT with public_repo scope) or run `gh auth login`.'
  );
  process.exit(1);
}

// Resolve a submission tool (prefer cross-platform komac).
async function onPath(cmd: string): Promise<boolean> {
  try {
    await $`${cmd} --version`.quiet();
    return true;
  } catch {
    return false;
  }
}

let tool: 'komac' | 'wingetcreate' | null = null;
if (await onPath('komac')) tool = 'komac';
else if (await onPath('wingetcreate')) tool = 'wingetcreate';

if (!tool) {
  console.error('❌ Need `komac` or `wingetcreate` on PATH:');
  console.error('   • macOS / Linux:  brew install komac');
  console.error('   • Windows:        winget install KOMAC   (or Microsoft.WingetCreate)');
  process.exit(1);
}
console.log(
  `🛠️  Using ${tool}${dryRun && tool === 'wingetcreate' ? ' (note: --dry-run is most reliable with komac)' : ''}\n`
);

// Build invocation. Both tools share `update <id> --version --urls`.
const cmdArgs = ['update', PACKAGE_ID, '--version', version, '--urls', installerUrl];
if (!dryRun) cmdArgs.push('--submit');
else if (tool === 'komac') cmdArgs.push('--dry-run');
// komac reads the token from $GITHUB_TOKEN; wingetcreate takes --token.
const env = { ...process.env, GITHUB_TOKEN: token };
if (tool === 'wingetcreate') cmdArgs.push('--token', token);

const proc = Bun.spawn([tool, ...cmdArgs], {
  cwd: ROOT,
  env,
  stdout: 'inherit',
  stderr: 'inherit'
});
const code = await proc.exited;
if (code !== 0) {
  console.error(`\n❌ ${tool} exited with code ${code}`);
  process.exit(code);
}

console.log(
  dryRun
    ? '\n✅ Dry run complete — no PR opened.'
    : '\n✅ Submitted. Track the PR at https://github.com/microsoft/winget-pkgs/pulls'
);

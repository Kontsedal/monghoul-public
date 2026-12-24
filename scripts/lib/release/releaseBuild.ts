/** The pure half of `release-build.ts`. */
import {
  type BuildTarget,
  expectedAssets,
  isPrerelease,
  UPDATER_PLATFORMS,
  updaterAsset
} from './releaseDraft';

/** The Rust target a macOS leg passes to `tauri build --target`. Windows and Linux build the host. */
export const MAC_RUST_TARGETS: Readonly<Partial<Record<BuildTarget, string>>> = {
  'mac-arm64': 'aarch64-apple-darwin',
  'mac-x64': 'x86_64-apple-darwin'
};

/** The bundles each leg asks for. A pre-release builds no MSI (see `expectedAssets`). */
export function tauriBundles(target: BuildTarget, version: string): string {
  switch (target) {
    case 'mac-arm64':
    case 'mac-x64':
      return 'app,dmg';
    case 'win-x64':
      return isPrerelease(version) ? 'nsis' : 'nsis,msi';
    case 'linux-x64':
      return 'deb,rpm,appimage';
  }
}

/** The OS (`process.platform`) and CPU (`process.arch`) a leg builds on. */
export const BUILD_HOST: Readonly<Record<BuildTarget, { platform: string; arch: string }>> = {
  'mac-arm64': { platform: 'darwin', arch: 'arm64' },
  'mac-x64': { platform: 'darwin', arch: 'x64' },
  'win-x64': { platform: 'win32', arch: 'x64' },
  'linux-x64': { platform: 'linux', arch: 'x64' }
};

/**
 * `developer-id`: signed, hardened, notarized and stapled; a missing Apple secret stops the build.
 * `adhoc`: no Apple account and no notarization. Both make the updater signature.
 */
export type MacSigning = 'developer-id' | 'adhoc';

export const MAC_SIGNING_MODES: readonly MacSigning[] = ['developer-id', 'adhoc'];

/** The mode named by `--mac-signing`. No value means `developer-id`; an unknown one throws. */
export function parseMacSigning(value: string | undefined): MacSigning {
  if (value === undefined || value === '') return 'developer-id';
  const mode = MAC_SIGNING_MODES.find((m) => m === value);
  if (!mode)
    throw new Error(`Unknown mac signing mode "${value}". Use ${MAC_SIGNING_MODES.join(' or ')}.`);
  return mode;
}

/** Required env; `tauri build` would silently make an unsigned app, so a gap fails here. */
export function missingSigningEnv(
  target: BuildTarget,
  mode: MacSigning,
  env: Record<string, string | undefined>,
  signUpdatesLater = false
): string[] {
  // With `signUpdatesLater` a throwaway key signs the build, and `release-sign-updates.ts` signs
  // the updater files with the real key in a job that runs no dependency code.
  const missing = signUpdatesLater ? [] : ['TAURI_SIGNING_PRIVATE_KEY'].filter((key) => !env[key]);
  if (!target.startsWith('mac-') || mode === 'adhoc') return missing;
  const identity = env['APPLE_SIGNING_IDENTITY'];
  if (!identity) missing.push('APPLE_SIGNING_IDENTITY');
  if (identity === '-') missing.push('APPLE_SIGNING_IDENTITY (it is "-", the ad-hoc identity)');
  const apiKey = ['APPLE_API_ISSUER', 'APPLE_API_KEY', 'APPLE_API_KEY_PATH'];
  const appleId = ['APPLE_ID', 'APPLE_PASSWORD', 'APPLE_TEAM_ID'];
  const has = (keys: string[]) => keys.every((key) => env[key]);
  if (!has(apiKey) && !has(appleId)) {
    missing.push(`${apiKey.join(' + ')} (or ${appleId.join(' + ')})`);
  }
  return missing;
}

/** In `adhoc` mode no `APPLE_*` value is passed, since even an empty one makes Tauri notarize. */
export function buildEnv(
  target: BuildTarget,
  mode: MacSigning,
  env: Record<string, string | undefined>
): Record<string, string | undefined> {
  if (!target.startsWith('mac-') || mode === 'developer-id') return { ...env };
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('APPLE_')));
}

/** The extra `tauri build` arguments: an `adhoc` macOS leg signs with the identity `-`. */
export function tauriSigningArgs(target: BuildTarget, mode: MacSigning): string[] {
  if (!target.startsWith('mac-') || mode === 'developer-id') return [];
  return ['--config', JSON.stringify({ bundle: { macOS: { signingIdentity: '-' } } })];
}

/** `gatekeeper` for notarized apps, `adhoc-signature` otherwise. */
export function macAppChecks(
  target: BuildTarget,
  mode: MacSigning
): ('gatekeeper' | 'adhoc-signature')[] {
  if (!target.startsWith('mac-')) return [];
  return mode === 'developer-id' ? ['gatekeeper'] : ['adhoc-signature'];
}

/** True when `codesign -dv` output describes an ad-hoc signature. */
export function isAdhocSignature(codesignDisplay: string): boolean {
  return /^Signature=adhoc$/m.test(codesignDisplay);
}

/**
 * The sidecars a leg smoke-tests, from its bundle folder. On macOS, the signed copy inside the app.
 * On Linux also the copy inside the AppImage, because linuxdeploy changes that file.
 */
export function packedSidecars(target: BuildTarget): string[] {
  if (target.startsWith('mac-')) return ['macos/Monghoul.app/Contents/MacOS/server'];
  if (target === 'win-x64') return ['../server.exe'];
  return ['../server', 'appimage/Monghoul.AppDir/usr/bin/server'];
}

/** One release file: the bundle subfolder it is in, its file-name ending, and its release name. */
export interface CollectRule {
  dir: string;
  suffix: string;
  name: string;
}

/** The bundle subfolder `tauri build` writes each kind of file to. */
const BUNDLE_SOURCES: readonly { dir: string; suffix: string }[] = [
  { dir: 'dmg', suffix: '.dmg' },
  { dir: 'macos', suffix: '.app.tar.gz' },
  { dir: 'nsis', suffix: '-setup.exe' },
  { dir: 'msi', suffix: '.msi' },
  { dir: 'deb', suffix: '.deb' },
  { dir: 'rpm', suffix: '.rpm' },
  { dir: 'appimage', suffix: '.AppImage' }
];

/** Names come from `expectedAssets`; renaming keeps a `.sig` valid. */
export function collectRules(target: BuildTarget, version: string): CollectRule[] {
  return expectedAssets(version)[target].map((name) => {
    const isSig = name.endsWith('.sig');
    const file = isSig ? name.slice(0, -'.sig'.length) : name;
    const source = BUNDLE_SOURCES.find((s) => file.endsWith(s.suffix));
    if (!source) throw new Error(`No bundle folder is known for ${name}.`);
    return { dir: source.dir, suffix: isSig ? `${source.suffix}.sig` : source.suffix, name };
  });
}

/** Each rule matches exactly one file; DMG leftovers (`rw.*`) never match. */
export function planCollect(
  rules: CollectRule[],
  listing: Record<string, string[]>
): { copies: { from: string; to: string }[]; problems: string[] } {
  const copies: { from: string; to: string }[] = [];
  const problems: string[] = [];
  for (const rule of rules) {
    const files = (listing[rule.dir] ?? []).filter(
      (file) => file.endsWith(rule.suffix) && !file.startsWith('rw.')
    );
    const [only] = files;
    if (files.length === 1 && only !== undefined) {
      copies.push({ from: `${rule.dir}/${only}`, to: rule.name });
    } else {
      const found = files.length === 0 ? 'none' : files.join(', ');
      problems.push(
        `${rule.name}: wanted one *${rule.suffix} in bundle/${rule.dir}, found ${found}.`
      );
    }
  }
  return { copies, problems };
}

/** The updater file this leg builds: the one the updater downloads for its platform. */
export function legUpdaterAssets(target: BuildTarget, version: string): string[] {
  return Object.entries(UPDATER_PLATFORMS)
    .filter(([, leg]) => leg === target)
    .map(([platform]) => updaterAsset(platform, version));
}

/**
 * Why this `patchelf` cannot build the AppImage, or null. linuxdeploy sets a library path in every
 * program it packs. The `patchelf` 0.18.0 inside it breaks a sidecar built with `--trim`, which
 * then crashes at start, so `PATCHELF` names the system's.
 */
export function patchelfProblem(path: string | null, version: string): string | null {
  if (!path) return 'The AppImage needs patchelf. Install it: sudo apt-get install patchelf';
  if (/\b0\.18\./.test(version)) {
    return `${path} is ${version.trim()}, which breaks the trimmed sidecar. Use the one of Ubuntu 22.04, 0.14.3.`;
  }
  return null;
}

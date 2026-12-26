import { describe, expect, it } from 'bun:test';
import {
  buildEnv,
  collectRules,
  isAdhocSignature,
  legUpdaterAssets,
  macAppChecks,
  missingSigningEnv,
  packedSidecars,
  parseMacSigning,
  patchelfProblem,
  planCollect,
  tauriBundles,
  tauriSigningArgs
} from '../releaseBuild';
import { BUILD_TARGETS, expectedAssets } from '../releaseDraft';

/** The bundle folders `tauri build` leaves, with the files the 2.3.0 builds held. */
const BUNDLES: Record<string, Record<string, string[]>> = {
  'mac-arm64': {
    dmg: ['Monghoul_2.3.0_aarch64.dmg', 'bundle_dmg.sh'],
    macos: ['Monghoul.app.tar.gz', 'Monghoul.app.tar.gz.sig', 'rw.12345.Monghoul_2.3.0_aarch64.dmg']
  },
  'win-x64': {
    nsis: ['Monghoul_2.3.0_x64-setup.exe', 'Monghoul_2.3.0_x64-setup.exe.sig'],
    msi: ['Monghoul_2.3.0_x64_en-US.msi', 'Monghoul_2.3.0_x64_en-US.msi.sig']
  },
  'linux-x64': {
    deb: ['Monghoul_2.3.0_amd64.deb', 'Monghoul_2.3.0_amd64.deb.sig'],
    rpm: ['Monghoul-2.3.0-1.x86_64.rpm', 'Monghoul-2.3.0-1.x86_64.rpm.sig'],
    appimage: [
      'Monghoul_2.3.0_amd64.AppImage',
      'Monghoul_2.3.0_amd64.AppImage.sig',
      'build_appimage.sh'
    ]
  }
};

describe('collectRules and planCollect', () => {
  it('has one rule for each file of every leg, final and pre-release', () => {
    for (const version of ['3.0.0', '3.0.0-rc.1']) {
      for (const target of BUILD_TARGETS) {
        expect(collectRules(target, version).map((r) => r.name)).toEqual(
          expectedAssets(version)[target]
        );
      }
    }
  });

  it('renames the macOS updater archive to carry its chip, with its signature', () => {
    const { copies, problems } = planCollect(
      collectRules('mac-arm64', '2.3.0'),
      BUNDLES['mac-arm64'] ?? {}
    );
    expect(problems).toEqual([]);
    expect(copies).toEqual([
      { from: 'dmg/Monghoul_2.3.0_aarch64.dmg', to: 'Monghoul_2.3.0_aarch64.dmg' },
      { from: 'macos/Monghoul.app.tar.gz', to: 'Monghoul_aarch64.app.tar.gz' },
      { from: 'macos/Monghoul.app.tar.gz.sig', to: 'Monghoul_aarch64.app.tar.gz.sig' }
    ]);
  });

  it('takes the Windows and Linux files under the names they already have', () => {
    for (const target of ['win-x64', 'linux-x64'] as const) {
      const { copies, problems } = planCollect(
        collectRules(target, '2.3.0'),
        BUNDLES[target] ?? {}
      );
      expect(problems).toEqual([]);
      for (const { from, to } of copies) expect(from.endsWith(`/${to}`)).toBe(true);
    }
  });

  it('gives a pre-release the release name whatever the bundler called the file', () => {
    const listing = {
      rpm: ['Monghoul-3.0.0~rc.1-1.x86_64.rpm', 'Monghoul-3.0.0~rc.1-1.x86_64.rpm.sig']
    };
    const rules = collectRules('linux-x64', '3.0.0-rc.1').filter((r) => r.dir === 'rpm');
    expect(planCollect(rules, listing).copies.map((c) => c.to)).toEqual([
      'Monghoul-3.0.0-rc.1-1.x86_64.rpm'
    ]);
  });

  it('collects the .sig of the updater file only, and leaves the throwaway ones behind', () => {
    const copied = (['win-x64', 'linux-x64'] as const).flatMap((target) =>
      planCollect(collectRules(target, '2.3.0'), BUNDLES[target] ?? {}).copies.map((c) => c.to)
    );
    expect(copied.filter((name) => name.endsWith('.sig'))).toEqual([
      'Monghoul_2.3.0_x64-setup.exe.sig',
      'Monghoul_2.3.0_amd64.deb.sig',
      'Monghoul_2.3.0_amd64.AppImage.sig'
    ]);
  });

  it('names a missing file and two candidates for one name', () => {
    const listing = {
      nsis: [
        'Monghoul_2.3.0_x64-setup.exe',
        'Monghoul_2.2.0_x64-setup.exe',
        'Monghoul_2.3.0_x64-setup.exe.sig'
      ],
      msi: ['Monghoul_2.3.0_x64_en-US.msi.sig']
    };
    const { problems } = planCollect(collectRules('win-x64', '2.3.0'), listing);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain(
      'found Monghoul_2.3.0_x64-setup.exe, Monghoul_2.2.0_x64-setup.exe'
    );
    expect(problems[1]).toContain(
      'Monghoul_2.3.0_x64_en-US.msi: wanted one *.msi in bundle/msi, found none'
    );
  });
});

describe('tauriBundles', () => {
  it('asks Windows for no MSI on a pre-release', () => {
    expect(tauriBundles('win-x64', '3.0.0')).toBe('nsis,msi');
    expect(tauriBundles('win-x64', '3.0.0-rc.1')).toBe('nsis');
    expect(tauriBundles('linux-x64', '3.0.0-rc.1')).toBe('deb,rpm,appimage');
    expect(tauriBundles('mac-x64', '3.0.0')).toBe('app,dmg');
  });
});

describe('missingSigningEnv', () => {
  const apple = {
    APPLE_SIGNING_IDENTITY: 'Developer ID Application: Monghoul (TEAM)',
    APPLE_API_ISSUER: 'i',
    APPLE_API_KEY: 'k',
    APPLE_API_KEY_PATH: '/p'
  };

  it('needs the updater key on every leg, in both modes', () => {
    for (const mode of ['developer-id', 'adhoc'] as const) {
      expect(missingSigningEnv('linux-x64', mode, {})).toEqual(['TAURI_SIGNING_PRIVATE_KEY']);
      expect(missingSigningEnv('mac-arm64', mode, { ...apple })).toContain(
        'TAURI_SIGNING_PRIVATE_KEY'
      );
    }
    expect(
      missingSigningEnv('win-x64', 'developer-id', { TAURI_SIGNING_PRIVATE_KEY: 'k' })
    ).toEqual([]);
  });

  it('needs an identity and one notarization login on macOS in developer-id mode', () => {
    const key = { TAURI_SIGNING_PRIVATE_KEY: 'k', APPLE_SIGNING_IDENTITY: 'Developer ID' };
    expect(missingSigningEnv('mac-arm64', 'developer-id', key)).toHaveLength(1);
    const apiKey = { ...key, APPLE_API_ISSUER: 'i', APPLE_API_KEY: 'k', APPLE_API_KEY_PATH: '/p' };
    expect(missingSigningEnv('mac-arm64', 'developer-id', apiKey)).toEqual([]);
    const appleId = { ...key, APPLE_ID: 'a', APPLE_PASSWORD: 'p', APPLE_TEAM_ID: 't' };
    expect(missingSigningEnv('mac-x64', 'developer-id', appleId)).toEqual([]);
    expect(
      missingSigningEnv('mac-x64', 'developer-id', { ...apiKey, APPLE_SIGNING_IDENTITY: '' })
    ).toEqual(['APPLE_SIGNING_IDENTITY']);
  });

  it('never accepts the ad-hoc identity or empty secrets as a developer-id build', () => {
    const adhocIdentity = { TAURI_SIGNING_PRIVATE_KEY: 'k', ...apple, APPLE_SIGNING_IDENTITY: '-' };
    expect(missingSigningEnv('mac-arm64', 'developer-id', adhocIdentity)[0]).toContain('ad-hoc');
    // What the workflow passes in adhoc mode: every Apple value empty.
    const empty = { TAURI_SIGNING_PRIVATE_KEY: 'k', APPLE_SIGNING_IDENTITY: '', APPLE_API_KEY: '' };
    expect(missingSigningEnv('mac-arm64', 'developer-id', empty)).toHaveLength(2);
  });

  it('asks for no Apple value in adhoc mode', () => {
    expect(missingSigningEnv('mac-arm64', 'adhoc', { TAURI_SIGNING_PRIVATE_KEY: 'k' })).toEqual([]);
    expect(missingSigningEnv('mac-x64', 'adhoc', { TAURI_SIGNING_PRIVATE_KEY: 'k' })).toEqual([]);
  });
});

describe('the macOS signing mode', () => {
  it('defaults to developer-id and refuses a mode it does not know', () => {
    expect(parseMacSigning(undefined)).toBe('developer-id');
    expect(parseMacSigning('')).toBe('developer-id');
    expect(parseMacSigning('adhoc')).toBe('adhoc');
    expect(parseMacSigning('developer-id')).toBe('developer-id');
    expect(() => parseMacSigning('none')).toThrow('Unknown mac signing mode');
    expect(() => parseMacSigning('Developer-ID')).toThrow('Unknown mac signing mode');
  });

  it('removes every APPLE_ value, empty ones too, from an adhoc macOS build', () => {
    const env = {
      TAURI_SIGNING_PRIVATE_KEY: 'k',
      APPLE_CERTIFICATE: 'p12',
      APPLE_SIGNING_IDENTITY: '',
      APPLE_ID: 'a',
      PATH: '/bin'
    };
    expect(buildEnv('mac-arm64', 'adhoc', env)).toEqual({
      TAURI_SIGNING_PRIVATE_KEY: 'k',
      PATH: '/bin'
    });
    expect(buildEnv('mac-arm64', 'developer-id', env)).toEqual(env);
    expect(buildEnv('win-x64', 'adhoc', env)).toEqual(env);
  });

  it('signs an adhoc macOS build with the identity -, and changes nothing else', () => {
    const args = tauriSigningArgs('mac-x64', 'adhoc');
    expect(args[0]).toBe('--config');
    expect(JSON.parse(args[1] ?? '')).toEqual({ bundle: { macOS: { signingIdentity: '-' } } });
    expect(tauriSigningArgs('mac-x64', 'developer-id')).toEqual([]);
    expect(tauriSigningArgs('linux-x64', 'adhoc')).toEqual([]);
  });

  it('runs Gatekeeper on a notarized app and the signature check on an adhoc one', () => {
    expect(macAppChecks('mac-arm64', 'developer-id')).toEqual(['gatekeeper']);
    expect(macAppChecks('mac-arm64', 'adhoc')).toEqual(['adhoc-signature']);
    expect(macAppChecks('win-x64', 'adhoc')).toEqual([]);
    expect(macAppChecks('linux-x64', 'developer-id')).toEqual([]);
  });

  it('reads an ad-hoc signature from codesign -dv output', () => {
    const adhoc =
      'Executable=/x/Monghoul\nCodeDirectory v=20400 size=1 flags=0x20002(adhoc,linker-signed)\nSignature=adhoc\nTeamIdentifier=not set\n';
    const developerId =
      'Authority=Developer ID Application: Monghoul (TEAM)\nTeamIdentifier=TEAM\n';
    expect(isAdhocSignature(adhoc)).toBe(true);
    expect(isAdhocSignature(developerId)).toBe(false);
    expect(isAdhocSignature('Signature=adhocx\n')).toBe(false);
  });
});

describe('packedSidecars', () => {
  it('runs the signed copy of the macOS app, and also the copy inside the AppImage', () => {
    expect(packedSidecars('mac-x64')).toEqual(['macos/Monghoul.app/Contents/MacOS/server']);
    expect(packedSidecars('win-x64')).toEqual(['../server.exe']);
    expect(packedSidecars('linux-x64')).toEqual([
      '../server',
      'appimage/Monghoul.AppDir/usr/bin/server'
    ]);
  });
});

describe('patchelfProblem', () => {
  it('takes the one of Ubuntu 22.04, and refuses 0.18 and none', () => {
    expect(patchelfProblem('/usr/bin/patchelf', 'patchelf 0.14.3\n')).toBeNull();
    expect(patchelfProblem('/usr/bin/patchelf', 'patchelf 0.18.0\n')).toContain('patchelf 0.18.0');
    expect(patchelfProblem(null, '')).toContain('apt-get install patchelf');
  });
});

describe('signing the updater files later', () => {
  it('asks for no updater key when a later job signs the updater files', () => {
    expect(missingSigningEnv('win-x64', 'developer-id', {}, true)).toEqual([]);
    expect(missingSigningEnv('win-x64', 'developer-id', {})).toEqual(['TAURI_SIGNING_PRIVATE_KEY']);
  });

  it('names the updater files each leg builds, and the five make the full set', () => {
    expect(legUpdaterAssets('win-x64', '3.0.0')).toEqual(['Monghoul_3.0.0_x64-setup.exe']);
    const all = BUILD_TARGETS.flatMap((target) => legUpdaterAssets(target, '3.0.0'));
    expect(all).toHaveLength(5);
    expect(new Set(all).size).toBe(5);
  });
});

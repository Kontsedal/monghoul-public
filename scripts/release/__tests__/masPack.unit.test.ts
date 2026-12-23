import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvFile } from '../../lib/envFile';
import {
  entitlementKeys,
  identityNames,
  isBuildNumber,
  LOCAL_APP_IDENTITY,
  linksSystemIcu,
  PROFILE_ENV,
  pickIdentity,
  profilePath,
  STORE_APP_IDENTITY,
  STORE_INSTALLER_IDENTITY,
  teamId
} from '../mas-pack';

/**
 * The pure parts of `scripts/release/mas-pack.ts`: which keychain identity signs which step, the team id it
 * carries, where the provisioning profile comes from, the build number App Store Connect takes, and
 * the entitlement check on the sidecar.
 */

const FIND_IDENTITY = `
  1) 36B9C8F6D93ABF86D15DC7B078D47A211990A5DD "Developer ID Application: Example Dev (ABCDE12345)"
  2) 0123456789ABCDEF0123456789ABCDEF01234567 "Apple Distribution: Example Dev (ABCDE12345)"
  3) 89ABCDEF0123456789ABCDEF0123456789ABCDEF "3rd Party Mac Developer Installer: Example Dev (ABCDE12345)"
     3 valid identities found
`;

describe('identityNames', () => {
  it('reads every quoted name from security find-identity', () => {
    expect(identityNames(FIND_IDENTITY)).toEqual([
      'Developer ID Application: Example Dev (ABCDE12345)',
      'Apple Distribution: Example Dev (ABCDE12345)',
      '3rd Party Mac Developer Installer: Example Dev (ABCDE12345)'
    ]);
  });

  it('reads nothing from a keychain with no identity', () => {
    expect(identityNames('     0 valid identities found\n')).toEqual([]);
  });
});

describe('pickIdentity', () => {
  const names = identityNames(FIND_IDENTITY);

  it('takes the store certificate for a store build', () => {
    expect(pickIdentity(names, STORE_APP_IDENTITY)).toBe(
      'Apple Distribution: Example Dev (ABCDE12345)'
    );
    expect(pickIdentity(names, STORE_INSTALLER_IDENTITY)).toBe(
      '3rd Party Mac Developer Installer: Example Dev (ABCDE12345)'
    );
  });

  it('takes the Developer ID for a local build', () => {
    expect(pickIdentity(names, LOCAL_APP_IDENTITY)).toBe(
      'Developer ID Application: Example Dev (ABCDE12345)'
    );
  });

  it('never takes the Developer ID for a store build', () => {
    expect(pickIdentity([names[0] as string], STORE_APP_IDENTITY)).toBeNull();
  });

  it('prefers the first prefix when the keychain has both names', () => {
    const both = [
      '3rd Party Mac Developer Application: A (ABCDE12345)',
      'Apple Distribution: A (ABCDE12345)'
    ];
    expect(pickIdentity(both, STORE_APP_IDENTITY)).toBe('Apple Distribution: A (ABCDE12345)');
  });
});

describe('profilePath', () => {
  it('takes --profile first', () => {
    const argv = ['bun', 'mas-pack.ts', '--profile', '/keys/store.provisionprofile'];
    expect(profilePath(argv, { [PROFILE_ENV]: '/env/other.provisionprofile' })).toBe(
      '/keys/store.provisionprofile'
    );
  });

  it('takes MAS_PROVISIONING_PROFILE when no --profile is given', () => {
    expect(PROFILE_ENV).toBe('MAS_PROVISIONING_PROFILE');
    expect(
      profilePath(['bun', 'mas-pack.ts'], { [PROFILE_ENV]: '/env/store.provisionprofile' })
    ).toBe('/env/store.provisionprofile');
  });

  it('is null with neither, so the build stops before it starts', () => {
    expect(profilePath(['bun', 'mas-pack.ts'], {})).toBeNull();
    expect(profilePath(['bun', 'mas-pack.ts'], { [PROFILE_ENV]: '' })).toBeNull();
  });

  it('does not take the next flag as the path', () => {
    expect(profilePath(['bun', 'mas-pack.ts', '--profile', '--local'], {})).toBeNull();
  });
});

describe('teamId', () => {
  it('reads the team id at the end of the name', () => {
    expect(teamId('Apple Distribution: Example Dev (ABCDE12345)')).toBe('ABCDE12345');
  });

  it('is null when the name carries none', () => {
    expect(teamId('Apple Distribution: Example Dev')).toBeNull();
  });
});

describe('isBuildNumber', () => {
  it('takes one to three whole numbers', () => {
    for (const value of ['7', '2.0', '2.0.101']) expect(isBuildNumber(value)).toBe(true);
  });

  it('refuses a pre-release, four numbers (iOS only), or an empty value', () => {
    for (const value of ['2.0.1-beta', '2.0.1.1', '', '2..1']) {
      expect(isBuildNumber(value)).toBe(false);
    }
  });
});

describe('entitlementKeys', () => {
  it('reads the keys of a codesign entitlements plist, sorted', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
      <key>com.apple.security.inherit</key><true/>
      <key>com.apple.security.app-sandbox</key><true/>
    </dict></plist>`;
    expect(entitlementKeys(xml)).toEqual([
      'com.apple.security.app-sandbox',
      'com.apple.security.inherit'
    ]);
  });
});

describe('loadEnvFile', () => {
  let dir = '';
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env['MAS_PACK_TEST_A'];
    delete process.env['MAS_PACK_TEST_B'];
  });

  it('copies set values into the environment and skips comments and empty values', () => {
    dir = mkdtempSync(join(tmpdir(), 'monghoul-env-file-'));
    const file = join(dir, '.env.prod');
    writeFileSync(file, '# a comment\nMAS_PACK_TEST_A=one=two\n\nMAS_PACK_TEST_B=\n');

    loadEnvFile(file);

    expect(process.env['MAS_PACK_TEST_A']).toBe('one=two');
    expect(process.env['MAS_PACK_TEST_B']).toBeUndefined();
  });
});

describe('linksSystemIcu', () => {
  // `otool -L` of the 2.0.3 sidecar, which App Review refused for its ICU calls.
  const STOCK_BUN = `server:
	/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation (compatibility version 150.0.0, current version 4201.0.0)
	/usr/lib/libicucore.A.dylib (compatibility version 1.0.0, current version 78.1.0)
	/usr/lib/libresolv.9.dylib (compatibility version 1.0.0, current version 1.0.0)
	/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)
`;

  it("finds Apple's ICU in a stock Bun sidecar", () => {
    expect(linksSystemIcu(STOCK_BUN)).toBe(true);
  });

  it('passes a sidecar whose Bun carries its own ICU', () => {
    const own = STOCK_BUN.replace(/^.*libicucore.*\n/m, '');
    expect(linksSystemIcu(own)).toBe(false);
  });

  it("does not take a file with a longer name for Apple's ICU", () => {
    expect(
      linksSystemIcu('\t/usr/lib/libicucore.A.dylib.backup (compatibility version 1.0.0)')
    ).toBe(false);
  });
});

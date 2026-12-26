/**
 * `platform/installKind.ts` — whether a package manager owns this install.
 *
 * The answer gates the app's own updater. Getting it wrong in one direction offers a Flatpak user
 * an AppImage that would be written over a read-only sandbox; getting it wrong in the other
 * silently stops every other install from ever updating. So both directions are pinned here.
 *
 * `/.flatpak-info` cannot be created on the test host, so the cases that need it absent run
 * against the real filesystem and the environment variable carries the positive case. That is the
 * signal the sidecar actually reads first, and it is the one a child process inherits.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  type DistributionProbe,
  distributionChannel,
  installChannel
} from '@sidecar/platform/installKind';

const FLATPAK_ID = 'FLATPAK_ID';
const CHANNEL = 'MONGHOUL_INSTALL_CHANNEL';
const SNAP_VARS = ['SNAP', 'SNAP_NAME'];

afterEach(() => {
  for (const name of SNAP_VARS) delete process.env[name];
  delete process.env[FLATPAK_ID];
  delete process.env[CHANNEL];
});

/** An install that is a deb, so the test host's own packages do not decide the answer. */
const DEB: Partial<DistributionProbe> = {
  platform: 'linux',
  exists: (path) => path === '/var/lib/dpkg/info/monghoul.list'
};

describe('installChannel', () => {
  it('is null on an ordinary install', () => {
    expect(installChannel(DEB)).toBeNull();
  });

  it('names Flatpak when the sandbox names the app', () => {
    process.env[FLATPAK_ID] = 'com.monghoul.app';

    expect(installChannel()).toBe('flatpak');
  });

  // The Tauri host sets the variable when the process runs in the Store package.
  it('names the Microsoft Store when the host says the app runs in its package', () => {
    process.env[CHANNEL] = 'msstore';

    expect(installChannel()).toBe('msstore');
  });

  // The host sets it when it was built with the `mas` cargo feature (src-tauri/src/mas.rs).
  it('names the Mac App Store when the host was built for it', () => {
    process.env[CHANNEL] = 'macappstore';

    expect(installChannel()).toBe('macappstore');
  });

  it('does not take Flatpak from the host variable', () => {
    process.env[CHANNEL] = 'flatpak';

    expect(installChannel(DEB)).toBeNull();
  });

  it('treats an empty sandbox id as no sandbox', () => {
    process.env[FLATPAK_ID] = '';

    expect(installChannel(DEB)).toBeNull();
  });

  it('is null for an AppImage, which the updater replaces', () => {
    const env = { APPIMAGE: '/home/u/Monghoul.AppImage', APPDIR: '/tmp/.mount_M1' };
    const execPath = '/tmp/.mount_M1/usr/bin/server';

    expect(installChannel({ platform: 'linux', env, execPath, exists: () => false })).toBeNull();
  });

  // The rpm, an AUR package, and a build a distribution made.
  it('is system for any other Linux package', () => {
    const install = {
      platform: 'linux' as const,
      execPath: '/usr/bin/server',
      exists: () => false
    };

    expect(installChannel({ ...install, env: {} })).toBe('system');
    expect(installChannel({ ...install, env: { NODE_ENV: 'development' } })).toBeNull();
    expect(installChannel({ ...install, platform: 'darwin', env: {} })).toBeNull();
  });

  it('ignores a channel value it does not know', () => {
    process.env[CHANNEL] = 'winget';

    expect(installChannel(DEB)).toBeNull();
  });
});

describe('installChannel in a snap', () => {
  const realExecPath = process.execPath;
  afterEach(() => {
    Object.defineProperty(process, 'execPath', { value: realExecPath, configurable: true });
  });

  function runAt(execPath: string) {
    Object.defineProperty(process, 'execPath', { value: execPath, configurable: true });
  }

  it('names the Snap Store when the sidecar runs under $SNAP', () => {
    process.env['SNAP_NAME'] = 'monghoul';
    process.env['SNAP'] = '/snap/monghoul/12';
    runAt('/snap/monghoul/12/usr/bin/server');

    expect(installChannel()).toBe('snap');
  });

  // A terminal that is itself a snap leaks SNAP* into a .deb install.
  it('is null when the variables leaked but the sidecar is outside $SNAP', () => {
    process.env['SNAP_NAME'] = 'monghoul';
    process.env['SNAP'] = '/snap/monghoul/12';
    runAt('/usr/bin/server');

    expect(installChannel(DEB)).toBeNull();
  });

  it('is null in another snap', () => {
    process.env['SNAP_NAME'] = 'code';
    process.env['SNAP'] = '/snap/code/12';
    runAt('/snap/code/12/usr/bin/server');

    expect(installChannel(DEB)).toBeNull();
  });
});

describe('distributionChannel', () => {
  function probe(over: Partial<DistributionProbe> & { files?: string[] } = {}) {
    const { files = [], ...rest } = over;
    return {
      platform: 'linux' as const,
      execPath: '/usr/bin/server',
      env: {},
      exists: (path: string) => files.includes(path),
      ...rest
    };
  }

  it('is dev for an unpackaged run, whatever else is set', () => {
    expect(distributionChannel(probe({ env: { NODE_ENV: 'development' } }))).toBe('dev');
    expect(
      distributionChannel(probe({ env: { TAURI_ENV_DEBUG: 'true' }, platform: 'win32' }))
    ).toBe('dev');
    expect(
      distributionChannel(
        probe({ env: { NODE_ENV: 'development', FLATPAK_ID: 'com.monghoul.app' } })
      )
    ).toBe('dev');
  });

  it('is flatpak from the sandbox variable or the sandbox file', () => {
    expect(distributionChannel(probe({ env: { FLATPAK_ID: 'com.monghoul.app' } }))).toBe('flatpak');
    expect(distributionChannel(probe({ files: ['/.flatpak-info'] }))).toBe('flatpak');
  });

  it('is msstore and macappstore as the host says', () => {
    const win = { platform: 'win32' as const };
    expect(distributionChannel(probe({ ...win, env: { [CHANNEL]: 'msstore' } }))).toBe('msstore');
    expect(
      distributionChannel(probe({ platform: 'darwin', env: { [CHANNEL]: 'macappstore' } }))
    ).toBe('macappstore');
  });

  it('ignores a host channel value it does not know', () => {
    expect(distributionChannel(probe({ platform: 'win32', env: { [CHANNEL]: 'winget' } }))).toBe(
      'direct'
    );
  });

  it('is snap when the sidecar runs under $SNAP', () => {
    const env = { SNAP_NAME: 'monghoul', SNAP: '/snap/monghoul/12' };
    expect(distributionChannel(probe({ env, execPath: '/snap/monghoul/12/usr/bin/server' }))).toBe(
      'snap'
    );
  });

  it('is not snap when the variables leaked into a .deb install', () => {
    const env = { SNAP_NAME: 'monghoul', SNAP: '/snap/monghoul/12' };
    const files = ['/var/lib/dpkg/info/monghoul.list'];
    expect(distributionChannel(probe({ env, files, execPath: '/usr/bin/server' }))).toBe('deb');
  });

  it('does not take a path that only shares the prefix of $SNAP', () => {
    const env = { SNAP_NAME: 'monghoul', SNAP: '/snap/monghoul/12' };
    expect(distributionChannel(probe({ env, execPath: '/snap/monghoul/123/server' }))).toBe(
      'linux-other'
    );
  });

  it('is appimage when the runtime variable is set and the sidecar lies under APPDIR', () => {
    const env = { APPIMAGE: '/home/u/Monghoul.AppImage', APPDIR: '/tmp/.mount_Mongh1' };
    expect(distributionChannel(probe({ env, execPath: '/tmp/.mount_Mongh1/usr/bin/server' }))).toBe(
      'appimage'
    );
  });

  it('is appimage when APPDIR is not set', () => {
    const env = { APPIMAGE: '/home/u/Monghoul.AppImage' };
    expect(distributionChannel(probe({ env }))).toBe('appimage');
  });

  it('is not appimage when the variable leaked from a parent AppImage', () => {
    const env = { APPIMAGE: '/home/u/Other.AppImage', APPDIR: '/tmp/.mount_Other1' };
    const files = ['/var/lib/dpkg/info/monghoul.list'];
    expect(distributionChannel(probe({ env, files, execPath: '/usr/bin/server' }))).toBe('deb');
  });

  it('is deb when dpkg lists the monghoul package', () => {
    expect(distributionChannel(probe({ files: ['/var/lib/dpkg/info/monghoul.list'] }))).toBe('deb');
  });

  it('is linux-other for any other Linux install', () => {
    expect(distributionChannel(probe())).toBe('linux-other');
  });

  it('is direct on Windows and macOS with no store channel', () => {
    expect(distributionChannel(probe({ platform: 'win32' }))).toBe('direct');
    expect(distributionChannel(probe({ platform: 'darwin' }))).toBe('direct');
  });
});

/**
 * `platform/updater.ts`: the app's one update checker. The check at start and the App Menu drawer's
 * button share its pending `Update` and its status, so they do not run concurrent `check()` calls
 * or offer a version the other has installed; the cases that pin those are named below.
 * `checkForUpdates` takes only an updater.
 *
 * The state is module-scoped, so every test resets it first.
 */
import {
  __resetUpdaterForTest,
  checkForUpdates,
  installPendingUpdate,
  loadInstallChannel,
  resetLastCheck,
  updaterState
} from '@renderer/platform/updater';
import type { InstallChannel } from '@shared/installChannel';
import type { Update } from '@tauri-apps/plugin-updater';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const anUpdate = (version: string, body: string | null = 'notes'): Update =>
  ({ version, body }) as unknown as Update;

function makeUpdater(
  over: { check?: () => Promise<Update | null>; managed?: InstallChannel } = {}
) {
  return {
    managedBy: vi.fn(async (): Promise<InstallChannel | null> => over.managed ?? null),
    check: vi.fn(over.check ?? (async () => null)),
    downloadAndInstall: vi.fn(async (_u: Update) => {}),
    openDownloadPage: vi.fn(async (_version: string) => {}),
    relaunch: vi.fn(async () => {})
  };
}

/**
 * Let the `managedBy()` await inside `checkForUpdates` settle, so `check()` has been reached.
 *
 * The Flatpak guard asks whether a package manager owns the install BEFORE it checks, so `check()`
 * is not called in the same microtask as `checkForUpdates`.
 */
const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 3; i += 1) await Promise.resolve();
};

const check = (updater: ReturnType<typeof makeUpdater>) => checkForUpdates({ updater });

beforeEach(() => {
  __resetUpdaterForTest();
});

describe('checkForUpdates', () => {
  /**
   * A package manager owns a Flatpak install, so the app must not offer its own update. The guard
   * is in `checkForUpdates` rather than at the call sites because the drawer's button always
   * checks — the auto-update toggle only gates the background check — so a guard anywhere else
   * would still let the button install an AppImage over a read-only sandbox.
   */
  it('does not check at all when a package manager owns the install', async () => {
    const updater = makeUpdater({ managed: 'flatpak', check: async () => anUpdate('2.0.0') });

    await check(updater);

    expect(updater.check).not.toHaveBeenCalled();
    expect(updaterState.availableUpdate.value).toBeNull();
    expect(updaterState.lastCheck.value).toBe('managed');
    expect(updaterState.managedBy.value).toBe('flatpak');
  });

  // The Store package: the Store delivers updates, and a self-update would write an NSIS
  // install beside the package.
  it('does not check at all in the Microsoft Store package', async () => {
    const updater = makeUpdater({ managed: 'msstore', check: async () => anUpdate('2.0.0') });

    await check(updater);

    expect(updater.check).not.toHaveBeenCalled();
    expect(updaterState.lastCheck.value).toBe('managed');
    expect(updaterState.managedBy.value).toBe('msstore');
  });

  it('leaves nothing installable behind on a managed install', async () => {
    const updater = makeUpdater({ managed: 'flatpak' });

    await check(updater);
    await installPendingUpdate({ updater });

    expect(updater.downloadAndInstall).not.toHaveBeenCalled();
    expect(updater.relaunch).not.toHaveBeenCalled();
  });

  // An rpm or an AUR package: the updater would ask for a password and then fail.
  it('checks on a system package, and opens the download page instead of an install', async () => {
    const updater = makeUpdater({ managed: 'system', check: async () => anUpdate('2.0.0') });

    await check(updater);
    expect(updaterState.availableUpdate.value).toMatchObject({ version: '2.0.0', manual: true });

    await installPendingUpdate({ updater });

    expect(updater.openDownloadPage).toHaveBeenCalledWith('2.0.0');
    expect(updater.downloadAndInstall).not.toHaveBeenCalled();
    expect(updater.relaunch).not.toHaveBeenCalled();
    expect(updaterState.availableUpdate.value?.version).toBe('2.0.0');
  });

  it('reports nothing to install when the running version is the latest', async () => {
    const updater = makeUpdater();

    await check(updater);

    expect(updaterState.availableUpdate.value).toBeNull();
    expect(updaterState.lastCheck.value).toBe('up-to-date');
  });

  it('holds the version and the notes when there is one', async () => {
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0', 'what changed') });

    await check(updater);

    expect(updaterState.availableUpdate.value).toEqual({
      version: '2.0.0',
      body: 'what changed',
      manual: false
    });
    // Not a transient verdict — the offer itself is what the surfaces read.
    expect(updaterState.lastCheck.value).toBe('idle');
  });

  it('reports a failure rather than letting it escape', async () => {
    const updater = makeUpdater({
      check: async () => {
        throw new Error('no network');
      }
    });

    await check(updater);

    expect(updaterState.lastCheck.value).toBe('error');
    expect(updaterState.availableUpdate.value).toBeNull();
  });

  it('clears a previous offer when the next check finds nothing', async () => {
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    await check(updater);
    expect(updaterState.availableUpdate.value).not.toBeNull();

    updater.check.mockResolvedValueOnce(null);
    await check(updater);

    expect(updaterState.availableUpdate.value).toBeNull();
  });

  /** The first of the three duplication bugs: two flows, two concurrent `check()` calls. */
  it('joins a check already running instead of starting a second', async () => {
    let release!: (u: Update | null) => void;
    const updater = makeUpdater({
      check: () =>
        new Promise<Update | null>((resolve) => {
          release = resolve;
        })
    });

    const first = check(updater);
    const second = check(updater);
    await flushMicrotasks();
    expect(updater.check).toHaveBeenCalledTimes(1);

    release(anUpdate('2.0.0'));
    await Promise.all([first, second]);

    expect(updaterState.availableUpdate.value?.version).toBe('2.0.0');
  });

  it('is ready to check again once the shared one has settled', async () => {
    const updater = makeUpdater();

    await check(updater);
    await check(updater);

    expect(updater.check).toHaveBeenCalledTimes(2);
  });

  /**
   * Every install checks, however old.
   */
  it('checks with no window to fall outside of', async () => {
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });

    await check(updater);

    expect(updater.check).toHaveBeenCalledTimes(1);
    expect(updaterState.availableUpdate.value?.version).toBe('2.0.0');
  });
});

describe('installPendingUpdate', () => {
  it('downloads the update the check found, then relaunches', async () => {
    const update = anUpdate('2.0.0');
    const updater = makeUpdater({ check: async () => update });
    await check(updater);

    await installPendingUpdate({ updater });

    expect(updater.downloadAndInstall).toHaveBeenCalledWith(update);
    expect(updater.relaunch).toHaveBeenCalledTimes(1);
  });

  it('does nothing with no update in hand', async () => {
    const updater = makeUpdater();

    await installPendingUpdate({ updater });

    expect(updater.downloadAndInstall).not.toHaveBeenCalled();
  });

  /** The second duplication bug: one flow installed, the other went on offering the same one. */
  it('does nothing once the check has replaced the offer with nothing', async () => {
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    await check(updater);
    updater.check.mockResolvedValueOnce(null);
    await check(updater);

    await installPendingUpdate({ updater });

    expect(updater.downloadAndInstall).not.toHaveBeenCalled();
  });

  it('reports a failed download and does not relaunch', async () => {
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    await check(updater);
    updater.downloadAndInstall.mockRejectedValueOnce(new Error('disk full'));

    await installPendingUpdate({ updater });

    expect(updaterState.installError.value).toBe('Update failed: disk full');
    // The CHECK did not fail. An 'error' here made the drawer say "Check failed".
    expect(updaterState.lastCheck.value).toBe('idle');
    expect(updater.relaunch).not.toHaveBeenCalled();
    // Still in hand, so the user can try again.
    expect(updaterState.availableUpdate.value?.version).toBe('2.0.0');
  });

  it('installs the same update again on a retry, and clears the old error', async () => {
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    await check(updater);
    updater.downloadAndInstall.mockRejectedValueOnce(new Error('connection reset'));
    await installPendingUpdate({ updater });
    expect(updaterState.installError.value).toBe('Update failed: connection reset');

    await installPendingUpdate({ updater });

    expect(updater.downloadAndInstall).toHaveBeenCalledTimes(2);
    expect(updater.relaunch).toHaveBeenCalledTimes(1);
    expect(updaterState.installError.value).toBeNull();
  });

  it('reports a failed relaunch after a good install', async () => {
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    await check(updater);
    updater.relaunch.mockRejectedValueOnce(new Error('no permission'));

    await installPendingUpdate({ updater });

    expect(updaterState.installError.value).toBe('Update failed: no permission');
    expect(updaterState.installing.value).toBe(false);
  });

  it('does not check while an install runs', async () => {
    let release!: () => void;
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    await check(updater);
    updater.downloadAndInstall.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );
    const install = installPendingUpdate({ updater });

    updater.check.mockResolvedValueOnce(null);
    await check(updater);

    expect(updater.check).toHaveBeenCalledTimes(1);
    expect(updaterState.availableUpdate.value?.version).toBe('2.0.0');
    release();
    await install;
  });

  it('keeps the offer when an install starts while a check runs', async () => {
    let answer!: (update: Update | null) => void;
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    await check(updater);
    updater.check.mockReturnValueOnce(
      new Promise<Update | null>((resolve) => {
        answer = resolve;
      })
    );
    let release!: () => void;
    updater.downloadAndInstall.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );

    const second = check(updater);
    await flushMicrotasks();
    const install = installPendingUpdate({ updater });
    answer(null);
    await second;

    // "Up to date" would clear the offer of the update that is installing.
    expect(updaterState.availableUpdate.value?.version).toBe('2.0.0');
    expect(updaterState.lastCheck.value).toBe('idle');
    release();
    await install;
    expect(updater.downloadAndInstall).toHaveBeenCalledWith(
      expect.objectContaining({ version: '2.0.0' })
    );
  });

  it('drops an install error once a check finds a different version', async () => {
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    await check(updater);
    updater.downloadAndInstall.mockRejectedValueOnce(new Error('disk full'));
    await installPendingUpdate({ updater });

    updater.check.mockResolvedValueOnce(anUpdate('2.0.1'));
    await check(updater);

    expect(updaterState.installError.value).toBeNull();
    expect(updaterState.availableUpdate.value?.version).toBe('2.0.1');
  });

  it('keeps an install error when a check finds the same version again', async () => {
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    await check(updater);
    updater.downloadAndInstall.mockRejectedValueOnce(new Error('disk full'));
    await installPendingUpdate({ updater });

    await check(updater);

    expect(updaterState.installError.value).toBe('Update failed: disk full');
  });

  it('refuses to start a second install while one is running', async () => {
    let release!: () => void;
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    updater.downloadAndInstall.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );
    await check(updater);

    const first = installPendingUpdate({ updater });
    expect(updaterState.installing.value).toBe(true);
    await installPendingUpdate({ updater });

    expect(updater.downloadAndInstall).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(updaterState.installing.value).toBe(false);
  });
});

describe('loadInstallChannel (2.1.0)', () => {
  it('reads the channel once, before any check', async () => {
    const updater = makeUpdater({ managed: 'macappstore' });
    await loadInstallChannel({ updater });
    await loadInstallChannel({ updater });
    expect(updaterState.managedBy.value).toBe('macappstore');
    expect(updater.managedBy).toHaveBeenCalledOnce();
    expect(updater.check).not.toHaveBeenCalled();
  });

  it('reads it again after a failed read', async () => {
    const updater = makeUpdater({ managed: 'msstore' });
    updater.managedBy.mockRejectedValueOnce(new Error('sidecar not ready'));
    await loadInstallChannel({ updater });
    expect(updaterState.managedBy.value).toBeNull();
    await loadInstallChannel({ updater });
    expect(updaterState.managedBy.value).toBe('msstore');
  });
});

describe('resetLastCheck', () => {
  it('clears the transient verdict and nothing else', async () => {
    const updater = makeUpdater({ check: async () => anUpdate('2.0.0') });
    await check(updater);
    updater.check.mockRejectedValueOnce(new Error('offline'));
    await check(updater);
    expect(updaterState.lastCheck.value).toBe('error');

    resetLastCheck();

    expect(updaterState.lastCheck.value).toBe('idle');
    // The offer survives, which is what lets the drawer close and reopen without forgetting it.
    expect(updaterState.availableUpdate.value?.version).toBe('2.0.0');
  });
});

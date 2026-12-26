import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { appMenuDrawerController } from '@renderer/features/appMenuDrawer/appMenuDrawer.controller';
import { createFakeDeps } from '@tests/helpers/client/fakeDeps';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The Security section's choice on a device with no credential store: what it shows in each
 * state, and what a change writes.
 */

vi.stubGlobal('__APP_VERSION__', '3.0.0');

type Status = Record<string, unknown>;

const LEGACY = {
  state: 'legacy',
  source: 'none',
  unreadableSecrets: 0,
  pendingSecrets: 0,
  migratedAt: null
};
const KEYCHAIN = { ...LEGACY, state: 'keychain', source: 'keychain' };

const live: { dispose: () => void }[] = [];
afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
});

function setup(status: Status, answer: boolean | 'keep them' = true) {
  const trpc = createFakeTrpc();
  trpc.answers.set('system.getSecretsStatus', status);
  const fakes = createFakeDeps();
  const asked: unknown[] = [];
  const deps = {
    ...fakes.deps,
    trpc: trpc.client,
    drawer: {
      isOpen: () => true,
      openDrawers: () => ['app-menu'],
      open: () => {},
      close: () => {},
      toggle: () => {}
    },
    features: { isVisible: () => true, setVisible: () => {} },
    updater: {
      managedBy: async () => null,
      check: async () => null,
      downloadAndInstall: async () => {},
      openDownloadPage: async () => {},
      relaunch: async () => {}
    },
    confirm: {
      ask: async (options: { onTertiary?: () => void }) => {
        asked.push(options);
        if (answer === 'keep them') {
          options.onTertiary?.();
          return false;
        }
        return answer;
      }
    }
  };
  const c = createTestController(appMenuDrawerController, {
    deps: deps as never,
    props: undefined as never
  });
  live.push(c);
  const writes = () =>
    trpc.calls
      .filter((call) => call.path === 'system.setSecretsFallback')
      .map((call) => call.input);
  return { c, asked, writes, signal };
}

describe('Remember passwords', () => {
  it('shows the session choice until the user chooses, and the stored one after', async () => {
    const ask = setup({ ...LEGACY, fallback: 'ask', storedPasswords: 0 });
    await ask.c.waitForIdle();
    expect(ask.c.api.rememberPasswords.value).toBe('session');

    const stored = setup({ ...LEGACY, fallback: 'stored', storedPasswords: 2 });
    await stored.c.waitForIdle();
    expect(stored.c.api.rememberPasswords.value).toBe('stored');
  });

  it('is absent on a device with a keychain', async () => {
    const { c } = setup(KEYCHAIN);
    await c.waitForIdle();
    expect(c.api.rememberPasswords.value).toBeNull();
  });

  it('writes a switch to stored with no question', async () => {
    const { c, asked, writes } = setup({ ...LEGACY, fallback: 'session', storedPasswords: 0 });
    await c.waitForIdle();
    await c.api.onRememberPasswordsChange('stored');
    expect([asked.length, writes()]).toEqual([
      0,
      [{ mode: 'stored', deleteStoredPasswords: false }]
    ]);
  });

  it('asks before a switch to the session deletes stored passwords', async () => {
    const yes = setup({ ...LEGACY, fallback: 'stored', storedPasswords: 2 });
    await yes.c.waitForIdle();
    await yes.c.api.onRememberPasswordsChange('session');
    expect([yes.asked.length, yes.writes()]).toEqual([
      1,
      [{ mode: 'session', deleteStoredPasswords: true }]
    ]);

    const keep = setup({ ...LEGACY, fallback: 'stored', storedPasswords: 2 }, 'keep them');
    await keep.c.waitForIdle();
    await keep.c.api.onRememberPasswordsChange('session');
    expect(keep.writes()).toEqual([{ mode: 'session', deleteStoredPasswords: false }]);

    const cancel = setup({ ...LEGACY, fallback: 'stored', storedPasswords: 2 }, false);
    await cancel.c.waitForIdle();
    await cancel.c.api.onRememberPasswordsChange('session');
    expect(cancel.writes()).toEqual([]);
  });

  it('writes nothing for the choice already in force', async () => {
    const { c, writes } = setup({ ...LEGACY, fallback: 'stored', storedPasswords: 0 });
    await c.waitForIdle();
    await c.api.onRememberPasswordsChange('stored');
    expect(writes()).toEqual([]);
  });
});

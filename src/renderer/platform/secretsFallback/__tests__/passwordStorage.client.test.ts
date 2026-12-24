import { storesTypedPassword } from '@renderer/features/modals/system/connectionModal/connectionModal.writes';
import {
  askWherePasswordsGo,
  chooseRememberPasswords,
  credentialStoreName
} from '@renderer/platform/secretsFallback/passwordStorage';
import type { ConfirmOptions } from '@renderer/platform/services/confirm';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { describe, expect, it } from 'vitest';

/**
 * The question a device with no credential store asks at the first save of a password: keep it
 * for this session, the default, or store it with reduced protection.
 */

const SET = { action: 'set', value: 'pw', persist: true };

function world(answer: 'keep' | 'store' | 'not now', claim = true) {
  const trpc = createFakeTrpc();
  trpc.answers.set('system.claimSecretsQuestion', { ask: claim });
  const asked: ConfirmOptions[] = [];
  const deps = {
    trpc: trpc.client,
    confirm: {
      ask: async (options: ConfirmOptions) => {
        asked.push(options);
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (answer === 'store') {
          options.onTertiary?.();
          return false;
        }
        return answer === 'keep';
      }
    }
  };
  const writes = () =>
    trpc.calls.filter((c) => c.kind === 'mutate').map((c) => [c.path, c.input] as const);
  return { deps, asked, writes };
}

describe('storesTypedPassword', () => {
  it('is true only for a typed password the save would store', () => {
    expect(storesTypedPassword({ secrets: { password: SET } })).toBe(true);
    expect(storesTypedPassword({ secrets: { password: { ...SET, persist: false } } })).toBe(false);
    expect(storesTypedPassword({ secrets: { password: { action: 'keep' } } })).toBe(false);
    expect(storesTypedPassword({ providerId: 'sqlite' })).toBe(false);
  });
});

describe('askWherePasswordsGo', () => {
  it('asks once, with Keep for this session as the main button, and records the choice', async () => {
    const { deps, asked, writes } = world('keep');
    await askWherePasswordsGo(deps, true);

    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      confirmLabel: 'Keep for this session',
      tertiaryLabel: 'Store with reduced protection',
      cancelLabel: 'Not now',
      variant: 'primary'
    });
    expect(writes()).toEqual([
      ['system.claimSecretsQuestion', undefined],
      ['system.setSecretsFallback', { mode: 'session', deleteStoredPasswords: false }]
    ]);
  });

  it('records stored for the second button', async () => {
    const { deps, writes } = world('store');
    await askWherePasswordsGo(deps, true);
    expect(writes().at(-1)).toEqual([
      'system.setSecretsFallback',
      { mode: 'stored', deleteStoredPasswords: false }
    ]);
  });

  it('records nothing for Not now, and lets the question come back', async () => {
    const { deps, writes } = world('not now');
    await askWherePasswordsGo(deps, true);
    expect(writes()).toEqual([
      ['system.claimSecretsQuestion', undefined],
      ['system.releaseSecretsQuestion', undefined]
    ]);
  });

  it('asks nothing when another window has the question, or the save stores no password', async () => {
    const other = world('keep', false);
    await askWherePasswordsGo(other.deps, true);
    expect(other.asked).toHaveLength(0);

    const none = world('keep');
    await askWherePasswordsGo(none.deps, false);
    expect([none.asked.length, none.writes().length]).toEqual([0, 0]);
  });

  it('shows the dialog once for two saves at once, and both wait for the answer', async () => {
    const { deps, asked, writes } = world('store');
    const order: string[] = [];
    await Promise.all([
      askWherePasswordsGo(deps, true).then(() => order.push('first')),
      askWherePasswordsGo(deps, true).then(() => order.push('second'))
    ]);
    expect(asked).toHaveLength(1);
    expect(writes().filter(([path]) => path === 'system.claimSecretsQuestion')).toHaveLength(1);
    expect(order).toEqual(['first', 'second']);
  });
});

describe('credentialStoreName', () => {
  it("names the store in the platform's own words", () => {
    expect(credentialStoreName('MacIntel')).toBe('the Keychain');
    expect(credentialStoreName('Win32')).toBe('Credential Manager');
    expect(credentialStoreName('Linux x86_64')).toBe('the Secret Service');
  });
});

describe('chooseRememberPasswords', () => {
  const choose = async (
    answer: 'keep' | 'store' | 'not now',
    choice: 'session' | 'stored',
    stored: number
  ) => {
    const w = world(answer);
    const changed = await chooseRememberPasswords(w.deps, choice, stored);
    return { changed, asked: w.asked, writes: w.writes() };
  };

  it('names how many stored passwords a switch to the session would delete, and deletes on yes', async () => {
    const yes = await choose('keep', 'session', 3);
    expect(yes.asked[0]).toMatchObject({
      confirmLabel: 'Delete 3 passwords',
      tertiaryLabel: 'Keep them',
      variant: 'danger'
    });
    expect(yes.asked[0]?.message).toContain('3 database passwords are saved');
    expect([yes.changed, yes.writes]).toEqual([
      true,
      [['system.setSecretsFallback', { mode: 'session', deleteStoredPasswords: true }]]
    ]);
  });

  it('keeps them on Keep them, and changes nothing on Cancel', async () => {
    const keep = await choose('store', 'session', 1);
    expect(keep.asked[0]?.confirmLabel).toBe('Delete 1 password');
    expect(keep.writes).toEqual([
      ['system.setSecretsFallback', { mode: 'session', deleteStoredPasswords: false }]
    ]);
    const cancel = await choose('not now', 'session', 1);
    expect([cancel.changed, cancel.writes]).toEqual([false, []]);
  });

  it('asks nothing with no stored password, or for a switch to stored', async () => {
    for (const [choice, stored] of [
      ['session', 0],
      ['stored', 4]
    ] as const) {
      const done = await choose('keep', choice, stored);
      expect([done.asked.length, done.writes]).toEqual([
        0,
        [['system.setSecretsFallback', { mode: choice, deleteStoredPasswords: false }]]
      ]);
    }
  });
});

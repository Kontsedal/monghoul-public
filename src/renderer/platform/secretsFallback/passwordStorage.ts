/**
 * Where a database password goes on a device with no credential store: the question at its first
 * save, and the Settings choice. The sidecar decides what a save writes (`secretsFallback.ts`):
 * until the user chooses, and after "for this session", a typed password is held for the session
 * only. This module asks, and records the answer.
 */

import { bindFor } from '@renderer/data/queries/rootQueries';
import { getSecretsStatusQuery } from '@renderer/data/queries/uiState';
import type { TrpcClient } from '@renderer/platform/deps';
import type { ConfirmOptions, ConfirmService } from '@renderer/platform/services/confirm';

export type RememberPasswords = 'session' | 'stored';

interface Deps {
  trpc: TrpcClient;
  confirm: ConfirmService;
}

/** The credential store the app could not reach, in the platform's own words. */
export function credentialStoreName(platform: string): string {
  const upper = platform.toUpperCase();
  if (upper.includes('MAC')) return 'the Keychain';
  if (upper.includes('WIN')) return 'Credential Manager';
  return 'the Secret Service';
}

const platformStore = () =>
  credentialStoreName(typeof navigator === 'undefined' ? '' : navigator.platform || '');

/** The help under the Settings choice, also the dialog's note. */
export const ALWAYS_STORED =
  'The AI access token, SSH passwords and cloud keys are stored with reduced protection either way.';

/** The Settings row reads the choice again. A root that has gone answers nothing, quietly. */
function readStatusAgain(deps: Deps): void {
  void Promise.resolve()
    .then(() => bindFor(deps.trpc, getSecretsStatusQuery).invalidate())
    .catch(() => {});
}

/** The question at the first stored password, without its button handler. */
export function passwordQuestion(store: string): ConfirmOptions {
  return {
    title: 'Where should passwords be kept?',
    message: `Monghoul cannot reach ${store}, so it cannot keep passwords the usual way.`,
    details:
      'Keep for this session: the password works until you quit, and the connection asks for it ' +
      'the next time. Store with reduced protection: the password is saved, encrypted with a ' +
      "key kept in Monghoul's own data, so a copy of that data can reveal it.",
    note: `You can change this in Settings, under Security. ${ALWAYS_STORED}`,
    confirmLabel: 'Keep for this session',
    tertiaryLabel: 'Store with reduced protection',
    cancelLabel: 'Not now',
    variant: 'primary'
  };
}

/** The question before a switch to the session deletes `count` stored passwords. */
export function deletePasswordsQuestion(count: number): ConfirmOptions {
  const plural = count === 1 ? '' : 's';
  return {
    title: 'Delete the saved passwords?',
    message: `${count} database password${plural} ${count === 1 ? 'is' : 'are'} saved on this device with reduced protection.`,
    details:
      'Delete them, and each connection asks for its password the next time you start ' +
      'Monghoul. Keep them, and only the passwords you type from now on are kept for the session.',
    confirmLabel: `Delete ${count} password${plural}`,
    tertiaryLabel: 'Keep them',
    cancelLabel: 'Cancel',
    variant: 'danger'
  };
}

/** The question in flight for one window's client, so two saves at once share it. */
const inFlight = new WeakMap<object, Promise<void>>();

async function ask(deps: Deps): Promise<void> {
  let claim: { ask: boolean } | undefined;
  try {
    claim = await deps.trpc.system.claimSecretsQuestion.mutate();
  } catch {
    // A claim that failed asks nothing. The save goes on, and the sidecar keeps a password for
    // the session until a choice is recorded, so nothing is stored by default.
    return;
  }
  // No question here: a credential store, a choice made, or another window asking. In the last
  // case this save keeps its password for the session.
  if (claim?.ask !== true) return;
  let store = false;
  const keep = await deps.confirm.ask({
    ...passwordQuestion(platformStore()),
    onTertiary: () => {
      store = true;
    }
  });
  if (!store && !keep) {
    // Not now: this save keeps the password for the session, and the next one asks again.
    await deps.trpc.system.releaseSecretsQuestion.mutate();
    return;
  }
  await deps.trpc.system.setSecretsFallback.mutate({
    mode: store ? 'stored' : 'session',
    deleteStoredPasswords: false
  });
  readStatusAgain(deps);
}

/**
 * Asks where passwords go before a save that stores one (`storesPassword`, which the connection
 * modal reads from its input), on a device that has not chosen. A
 * second save while the question is open waits for the same answer. Every answer lets the save go
 * on: the sidecar keeps the password for the session unless the user chose to store it.
 */
export async function askWherePasswordsGo(deps: Deps, storesPassword: boolean): Promise<void> {
  if (!storesPassword) return;
  let running = inFlight.get(deps.trpc);
  if (!running) {
    running = ask(deps).finally(() => inFlight.delete(deps.trpc));
    inFlight.set(deps.trpc, running);
  }
  await running;
}

/**
 * The Settings choice. A switch to the session with stored passwords asks whether to delete them,
 * and names how many. Answers whether anything changed.
 */
export async function chooseRememberPasswords(
  deps: Deps,
  choice: RememberPasswords,
  storedPasswords: number
): Promise<boolean> {
  let deleteStored = false;
  if (choice === 'session' && storedPasswords > 0) {
    let keepThem = false;
    const confirmed = await deps.confirm.ask({
      ...deletePasswordsQuestion(storedPasswords),
      onTertiary: () => {
        keepThem = true;
      }
    });
    if (!confirmed && !keepThem) return false;
    deleteStored = confirmed;
  }
  await deps.trpc.system.setSecretsFallback.mutate({
    mode: choice,
    deleteStoredPasswords: deleteStored
  });
  readStatusAgain(deps);
  return true;
}

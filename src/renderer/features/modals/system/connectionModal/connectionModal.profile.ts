/**
 * The edited profile's side of the connection modal: the secrets' presence and
 * the user's Clear presses, the revision a save names, and the Reload after a stale save.
 *
 * The modal opens with the safe view (`providerProfiles.get`), so it knows whether each secret is
 * stored, held for the session or unreadable, and never its value. The form's secret boxes start
 * empty; `connectionModal.profileInput.ts` turns a box and its state into the save's intent.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { computed, signal } from '@kontsedal/olas-core';
import { seedOfView } from '@renderer/data/queries/connections/profileRecords';
import type { SSHHostKey } from '@shared/connectionTypes';
import {
  MONGO_SECRET_FIELDS,
  type MongoProfileView,
  type MongoSecretField,
  type SecretPresence
} from '@shared/providers/mongodb/mongoProfileInput';
import { PROFILE_CONFLICT } from '@shared/providers/providerErrors';
import type { ConnectionSeed, SecretBoxState } from './connectionModal.types';

const NOTHING_STORED = Object.fromEntries(
  MONGO_SECRET_FIELDS.map((field) => [field, 'none'])
) as Record<MongoSecretField, SecretPresence>;

/** True for a save that named a revision the profile no longer has (a stable code). */
export function isStaleSave(error: unknown): boolean {
  return (error as { data?: { appCode?: string } } | null)?.data?.appCode === PROFILE_CONFLICT;
}

export interface ProfileStateCollaborators {
  view: MongoProfileView | undefined;
  /** The box that holds a secret's typed value; a Clear empties it. Read at call time. */
  boxOf: (field: MongoSecretField) => { set(value: string): void };
  /** Takes a newer seed into the fields the user did not change (`createConnectionForm`). */
  reseed: (seed: ConnectionSeed) => void;
  /** The host key the Security tab shows; a Reload takes the profile's current one. */
  recordedHostKey: { set(value: SSHHostKey | null): void };
}

export function createProfileState(ctx: Ctx, collaborators: ProfileStateCollaborators) {
  const { view } = collaborators;
  const presence = signal<Record<MongoSecretField, SecretPresence>>(
    view?.secrets ?? NOTHING_STORED
  );
  const cleared = signal<ReadonlySet<MongoSecretField>>(new Set());
  /** The revision the next save names: the opened one, or the one a Reload read. */
  const revision = signal(view?.configRevision ?? 1);
  const staleSave = signal(false);
  const reloading = signal(false);
  /** A Reload found the profile gone: the modal says so and Save is off. */
  const deleted = signal(false);

  const secrets = computed(() => {
    const state = {} as Record<MongoSecretField, SecretBoxState>;
    for (const field of MONGO_SECRET_FIELDS) {
      state[field] = cleared.value.has(field) ? 'cleared' : presence.value[field];
    }
    return state;
  });

  /** Whether the profile holds a password the save keeps: URI mode offers "Save password" for it. */
  const hasKeptPassword = (): boolean =>
    presence.value.password !== 'none' && !cleared.value.has('password');

  /** Marks the stored secret for removal on the save, and empties its box. */
  function clearSecret(field: MongoSecretField): void {
    collaborators.boxOf(field).set('');
    cleared.set(new Set([...cleared.peek(), field]));
  }

  function undoClearSecret(field: MongoSecretField): void {
    const next = new Set(cleared.peek());
    next.delete(field);
    cleared.set(next);
  }

  /**
   * Reads the profile again after a stale save and takes it into every field the user did not
   * change; the user's edits and Clear presses stay. The next save names the new revision.
   */
  async function reloadProfile(): Promise<void> {
    if (!view || reloading.peek()) return;
    reloading.set(true);
    try {
      const next = await ctx.deps.trpc.providerProfiles.get.query({ connectionId: view.id });
      if (next.availability !== 'available' || next.providerId !== 'mongodb') {
        throw new Error('This version of Monghoul cannot edit this connection.');
      }
      collaborators.reseed(seedOfView(next));
      presence.set(next.secrets);
      revision.set(next.configRevision);
      collaborators.recordedHostKey.set(next.sshHostKey);
      staleSave.set(false);
    } catch (error) {
      if ((error as { data?: { code?: string } } | null)?.data?.code === 'NOT_FOUND') {
        deleted.set(true);
        staleSave.set(false);
        return;
      }
      ctx.deps.toast.error('Could not reload the connection', {
        detail: error instanceof Error ? error.message : undefined
      });
    } finally {
      reloading.set(false);
    }
  }

  return {
    cleared,
    revision,
    staleSave,
    reloading,
    deleted,
    secrets,
    hasKeptPassword,
    clearSecret,
    undoClearSecret,
    reloadProfile
  };
}

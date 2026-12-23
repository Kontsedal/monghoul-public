import type { CtrlApi } from '@kontsedal/olas-core';
import { profileRecordOf } from '@renderer/data/queries/connections/profileRecords';
import type { connectionModalController } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openConnectionForm,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { MONGO_URI } from '@tests/clientIntegration/mongo';
import { addConnection, editConnection, profileView } from '@tests/clientIntegration/profileRoutes';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

/**
 * The connection modal on the v2 profile routes, over a real sidecar: it opens with the safe view,
 * keeps an untouched password, clears one on Clear, saves a rename through `updateDisplay`, and
 * offers Reload after a stale save.
 */

type ConnectionModalApi = CtrlApi<typeof connectionModalController>;

let harness: IntegrationHarness;

beforeAll(async () => {
  await installModalCatalog();
  harness = await createIntegrationHarness();
}, 90_000);

afterEach(async () => {
  harness.fakes.deps.modals?.closeAll();
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'modal disposed' });
  harness.fakes.toasts.length = 0;
  harness.faults.observed.length = 0;
  harness.faults.clear();
});

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  resetModalCatalog();
});

const unique = (name: string) => `${name}-${Math.random().toString(36).slice(2, 8)}`;

/** Opens the editor as the sidebar's Edit does: with the profile's safe view. */
async function openEdit(connectionId: string): Promise<ConnectionModalApi> {
  const profile = await harness.trpc.providerProfiles.get.query({ connectionId });
  if (profile.availability !== 'available' || profile.providerId !== 'mongodb')
    throw new Error('the profile is MongoDB');
  return openConnectionForm<ConnectionModalApi, 'edit-connection'>(harness, 'edit-connection', {
    mode: 'edit',
    profile
  });
}

async function saveAndClose(edit: ConnectionModalApi): Promise<void> {
  await edit.submit();
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the save closing' });
}

/** The profile as the renderer reads it: its record and each secret's presence. */
async function row(connectionId: string) {
  const view = await profileView(harness.trpc, connectionId);
  return { ...profileRecordOf(view), secrets: view.secrets };
}

const revisionOf = async (connectionId: string) =>
  (await harness.trpc.providerProfiles.list.query()).find((r) => r.id === connectionId)
    ?.configRevision;

const writes = (path: string) => harness.faults.observed.filter((op) => op.path === path).length;

/** A form-mode SCRAM profile with a stored password, on an address nothing listens on. */
async function withPassword(): Promise<string> {
  const created = await addConnection(harness.trpc, {
    name: unique('stored-password'),
    connectionMode: 'form',
    host: '127.0.0.1',
    port: 1,
    uri: 'mongodb://app@127.0.0.1:1',
    authMethod: 'username-password',
    username: 'app',
    password: 'kept-pw'
  });
  return created.id;
}

describe('the safe view and the secret intents', () => {
  it('opens with no stored secret and says one is saved', async () => {
    const id = await withPassword();
    const edit = await openEdit(id);

    expect(edit.password.value).toBe('');
    expect(edit.secrets.value.password).toBe('stored');
    expect(edit.username.value).toBe('app');
  });

  it('a password left alone stays through a settings save', async () => {
    const id = await withPassword();
    const edit = await openEdit(id);
    edit.timeoutMs.set(9000);

    await saveAndClose(edit);

    const saved = await row(id);
    expect([saved.timeout, saved.secrets.password]).toEqual([9000, 'stored']);
    expect(writes('providerProfiles.update')).toBe(1);
  });

  it('Clear removes the stored password on the save', async () => {
    const id = await withPassword();
    const edit = await openEdit(id);
    edit.clearSecret('password');

    await saveAndClose(edit);

    expect((await row(id)).secrets.password).toBe('none');
    const reopened = await openEdit(id);
    expect(reopened.secrets.value.password).toBe('none');
  });

  it('a typed password replaces the stored one', async () => {
    const id = await withPassword();
    const edit = await openEdit(id);
    edit.password.set('new-pw');

    await saveAndClose(edit);

    // The save sent the typed password as its `set` (the server cases check the stored value);
    // the view says a password is stored.
    const sent = harness.faults.observed.find((op) => op.path === 'providerProfiles.update')
      ?.input as { profile: { secrets: { password: unknown } } } | undefined;
    expect(sent?.profile.secrets.password).toEqual({
      action: 'set',
      value: 'new-pw',
      persist: true
    });
    expect((await row(id)).secrets.password).toBe('stored');
  });
});

describe('a rename alone', () => {
  it('saves through updateDisplay: the revision stays and the connection stays open', async () => {
    const { id } = await addConnection(harness.trpc, { name: unique('rename'), uri: MONGO_URI });
    await harness.trpc.connectionTree.connect.mutate({ connectionId: id });
    const before = await revisionOf(id);
    const edit = await openEdit(id);
    const name = unique('renamed');
    edit.name.set(name);

    await saveAndClose(edit);

    expect(writes('providerProfiles.updateDisplay')).toBe(1);
    expect(writes('providerProfiles.update')).toBe(0);
    expect((await row(id)).name).toBe(name);
    expect(await revisionOf(id)).toBe(before);
    const statuses = await harness.trpc.connectionTree.getConnectionStatuses.query();
    expect(statuses[id]).toBe('online');
  });
});

describe('a stale save', () => {
  it('shows the conflict, and Reload takes the other save and keeps the edit', async () => {
    const { id, name } = await addConnection(harness.trpc, {
      name: unique('stale'),
      uri: 'mongodb://127.0.0.1:1'
    });
    const edit = await openEdit(id);
    // Another window saves first.
    await editConnection(harness.trpc, { id, name, uri: 'mongodb://127.0.0.1:1', timeout: 7000 });
    edit.resultCap.set(250);

    await edit.submit();

    expect(edit.staleSave.value).toBe(true);
    expect(harness.fakes.toasts.filter((toast) => toast.level === 'error')).toEqual([]);
    expect(harness.root.api.modal.api.peek()).not.toBeNull();

    await edit.reloadProfile();

    expect(edit.staleSave.value).toBe(false);
    expect([edit.timeoutMs.value, edit.resultCap.value]).toEqual([7000, 250]);

    await saveAndClose(edit);
    const saved = await row(id);
    expect([saved.timeout, saved.resultCap]).toEqual([7000, 250]);
  });
});

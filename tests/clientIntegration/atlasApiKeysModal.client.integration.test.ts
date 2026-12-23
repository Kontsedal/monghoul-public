/**
 * The Atlas API-keys modal.
 *
 * ## Why this file is mostly **F**, with the reason written down
 *
 * Of the four procedures in `sidecar/providers/mongodb/atlas/atlas.ts` that the modal calls, exactly two can answer
 * honestly in a test:
 *
 *  - `getConfigState` reads the sidecar's own credential store (real, **S**),
 *  - `deleteCredentials` clears it (real, **S**), so `disconnect()` is fully driven here,
 *
 * while `saveCredentials` and `discoverProject` both build an `AtlasApiClient` and talk to
 * `cloud.mongodb.com` with a **real key pair against a real project**, whose IP access list has
 * to contain the caller. That is not a condition a fixture can arrange (no local server can be
 * made to answer it), so those two are `faults.answerNext` / `failNext`, which is exactly the
 * class the F seam documents as its own ("a value no server will produce"). Everything else in
 * each case still crosses the wire.
 *
 * The same reason is why the **stored** state is substituted in the prefill case: getting a
 * credential row into the store means going through `saveCredentials`, that is, through Atlas.
 *
 * Two things a reader needs:
 *
 *  1. **Trap 27**: this root's query cache outlives the case that warmed it, keyed by
 *     `connectionId`, so a substituted `getConfigState` only reaches a warm entry if something
 *     asks again: `atlasConfigQuery.invalidate(connectionId)` first, then open.
 *  2. `submit` / `disconnect` close the modal on success and leave it OPEN on failure, which is
 *     what each failure case asserts.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { atlasConfigQuery } from '@renderer/data/queries/connections/atlas';
import type { atlasApiKeysController } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.controller';
import { arrangeConnection, type ConnectedCollection } from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { addConnection } from '@tests/clientIntegration/profileRoutes';
import { serverErrorResponse } from '@tests/clientIntegration/testTrpcClient';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

type AtlasApi = CtrlApi<typeof atlasApiKeysController>;

const COLLECTION = 'orders';
const LABEL = 'atlas-api-keys';

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;

const open = async () =>
  await openModal<AtlasApi, 'atlas-api-keys'>(harness, 'atlas-api-keys', {
    connectionId: target.connectionId,
    connectionName: LABEL
  });

/** How many times `path` crossed the wire — for the whole FILE (trap 31). */
function wireCalls(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

async function closeModal(): Promise<void> {
  if (harness.root.api.modal.api.peek() === null) return;
  harness.fakes.deps.modals?.closeAll();
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal disposed' });
}

beforeAll(async () => {
  await installModalCatalog();
  fixture = await seedCollection('atlasapikeys', COLLECTION, [{ _id: 'o1', region: 'eu' }]);
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: LABEL,
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
}, 180_000);

afterEach(async () => {
  await closeModal();
  harness.faults.clear();
  harness.fakes.toasts.length = 0;
});

afterAll(async () => {
  resetModalCatalog();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the Atlas API-keys modal', () => {
  it('opens on the sidecar’s own answer: no credentials, nothing to submit', async () => {
    const modal = await open();

    // S — the real `getConfigState` off the sidecar's credential store. This is the prefill's
    // `!data?.configured` arm: there is nothing stored, so the Project ID field stays empty.
    await waitFor(() => modal.config.data.peek() !== undefined, { label: 'the stored config' });
    expect(modal.config.data.peek()).toEqual({ configured: false });
    expect(modal.projectId.peek()).toBe('');

    expect(modal.publicKey.peek()).toBe('');
    expect(modal.privateKey.peek()).toBe('');
    expect(modal.revealPrivate.peek()).toBe(false);
    expect(modal.detected.peek()).toBeNull();
    expect(modal.canSubmit.peek()).toBe(false);
    expect(modal.isPending.peek()).toBe(false);
    expect(modal.connectionName).toBe(LABEL);
  }, 60_000);

  it('refuses an auto-detect without both keys, before reaching the wire', async () => {
    const modal = await open();
    const before = wireCalls('atlas.discoverProject');

    await modal.autoDetect();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Enter both API keys first'
    });

    // `canSubmit` trims, so whitespace is not a key — the second half of the same guard.
    modal.publicKey.set('   ');
    modal.privateKey.set('   ');
    expect(modal.canSubmit.peek()).toBe(false);
    await modal.autoDetect();

    // One key is not both, either way round.
    modal.publicKey.set('abcdefgh');
    modal.privateKey.set('');
    expect(modal.canSubmit.peek()).toBe(false);
    await modal.autoDetect();

    expect(wireCalls('atlas.discoverProject')).toBe(before);
    expect(harness.fakes.toasts).toHaveLength(3);
  }, 60_000);

  it('fills the Project ID from a detected project, and reports both ways it can fail', async () => {
    const modal = await open();
    modal.publicKey.set('  abcdefgh  ');
    modal.privateKey.set('  0000-1111-2222  ');
    expect(modal.canSubmit.peek()).toBe(true);

    // F, with the reason above: `discoverProject` authenticates a real key pair against
    // cloud.mongodb.com and matches the cluster by hostname. The keys are TRIMMED on the way
    // out, which is what the input assertion below is for.
    harness.faults.answerNext('atlas.discoverProject', {
      found: true,
      projectId: 'proj-detected',
      projectName: 'Monghoul Test',
      clusterName: 'Cluster0'
    });
    const detecting = modal.autoDetect();
    // The three `isPending` members are one computed; this is the discover arm of it.
    expect(modal.isPending.peek()).toBe(true);
    await detecting;
    expect(modal.isPending.peek()).toBe(false);

    expect(modal.projectId.peek()).toBe('proj-detected');
    expect(modal.detected.peek()).toEqual({
      projectId: 'proj-detected',
      projectName: 'Monghoul Test',
      clusterName: 'Cluster0'
    });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Atlas project detected'
    });

    // `found: false` is the other arm of the same answer — it CLEARS what a previous detect
    // found rather than leaving a stale project on screen, and the Project ID it already
    // filled stays put for the user to correct.
    harness.faults.answerNext('atlas.discoverProject', { found: false });
    await modal.autoDetect();
    expect(modal.detected.peek()).toBeNull();
    expect(modal.projectId.peek()).toBe('proj-detected');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Could not auto-detect the project. Enter the Project ID manually.'
    });

    // A rejection is the third arm, and this one is deliberately NOT `trpcMutation` — the
    // controller's own catch reports the server's message rather than a generic prefix.
    harness.faults.failNext('atlas.discoverProject', new Error('IP address is not on the list'));
    await modal.autoDetect();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'IP address is not on the list'
    });
    // The `: 'Auto-detect failed'` half of that ternary is unreachable from here: a tRPC client
    // rejection is always an `Error` (`TRPCClientError.from`).
  }, 60_000);

  it('saves the keys, names the cluster it reached, and closes itself', async () => {
    const modal = await open();
    await waitFor(() => modal.config.data.peek() !== undefined, { label: 'the stored config' });
    modal.publicKey.set('abcdefgh');
    modal.privateKey.set('0000-1111-2222');
    modal.projectId.set('  proj-typed  ');

    // F — same reason: a save VALIDATES the keys against Atlas before storing them.
    harness.faults.answerNext('atlas.saveCredentials', {
      configured: true,
      authType: 'api-key',
      projectId: 'proj-typed',
      clusterName: 'Cluster0'
    });
    const saving = modal.submit();
    expect(modal.isPending.peek()).toBe(true);
    await saving;

    // The cluster name is in the toast when the save resolved one…
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Connected to Atlas (Cluster0)'
    });
    // …and the modal closes itself once the capability has been refreshed.
    await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal closing' });

    // …and it is absent when the save could not name one — the other arm of the same ternary.
    const again = await open();
    again.publicKey.set('abcdefgh');
    again.privateKey.set('0000-1111-2222');
    harness.faults.answerNext('atlas.saveCredentials', { configured: true, authType: 'api-key' });
    await again.submit();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Connected to Atlas'
    });
    await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the second close' });
  }, 60_000);

  it('keeps the form open when the save is refused, and says what Atlas said', async () => {
    const modal = await open();
    modal.publicKey.set('abcdefgh');
    modal.privateKey.set('nope');

    // The one branch here that a real Atlas key pair would produce as well: a refusal.
    harness.faults.failNext('atlas.saveCredentials', new Error('Invalid API key'));
    await modal.submit();

    // `trpcMutation`'s own toast — `submit`'s catch is empty precisely because of it.
    expect(
      harness.fakes.toasts.some(
        (toast) => toast.level === 'error' && toast.message.includes('Invalid API key')
      )
    ).toBe(true);
    // Still open, so the keys can be corrected rather than retyped.
    expect(harness.root.api.modal.api.peek()).not.toBeNull();
    expect(modal.isPending.peek()).toBe(false);
  }, 60_000);

  it('disconnects for real — the one write here the sidecar can finish on its own', async () => {
    const modal = await open();
    await waitFor(() => modal.config.data.peek() !== undefined, { label: 'the stored config' });

    // Declined first: the write must not happen. Removal deletes a credential the user has to go
    // back to Atlas to re-issue, so it asks.
    harness.fakes.confirm.answer = false;
    await modal.disconnect();
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Remove Atlas API keys?',
      confirmLabel: 'Remove keys',
      variant: 'danger'
    });
    expect(harness.fakes.confirm.asked.at(-1)?.message).toContain(LABEL);
    // Nothing crossed the wire, which is the whole of "Cancel means cancel" here.
    expect(wireCalls('atlas.deleteCredentials')).toBe(0);
    expect(harness.root.api.modal.api.peek()).not.toBeNull();

    // S — `deleteCredentials` only clears the sidecar's own store, so this is a real round trip
    // with a real answer rather than a substituted one.
    harness.fakes.confirm.answer = true;
    const removing = modal.disconnect();
    // Nothing is in flight yet: the confirm is awaited FIRST, so the write cannot have started
    // before the user answered. (The in-flight `isPending` is no longer observable from here —
    // it opens and closes inside the awaited chain, with no synchronous point between them.)
    expect(modal.isPending.peek()).toBe(false);
    await removing;

    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Atlas API keys removed'
    });
    await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal closing' });
    // And the store really is empty, as the sidecar reports it.
    expect(
      await harness.trpc.atlas.getConfigState.query({ connectionId: target.connectionId })
    ).toEqual({ configured: false });

    // A refused removal keeps the modal open with its own error toast, like the save.
    const again = await open();
    harness.faults.failNext('atlas.deleteCredentials', new Error('store is locked'));
    await again.disconnect();
    expect(
      harness.fakes.toasts.some(
        (toast) => toast.level === 'error' && toast.message.includes('store is locked')
      )
    ).toBe(true);
    expect(harness.root.api.modal.api.peek()).not.toBeNull();
  }, 60_000);

  it('prefills the stored Project ID once, and only when there is one', async () => {
    // F for the STORED state, for the same reason as the save: a credential row can only get
    // into the store through `saveCredentials`, i.e. through Atlas. Trap 27 — the entry is warm
    // from the cases above, so the substitution has to be asked for.
    harness.faults.answerAlways('atlas.getConfigState', {
      configured: true,
      authType: 'api-key',
      projectId: 'proj-stored',
      clusterName: 'Cluster0'
    });
    await atlasConfigQuery.invalidate(target.connectionId);

    const modal = await open();
    await waitFor(() => modal.projectId.peek() === 'proj-stored', {
      label: 'the one-shot prefill'
    });
    expect(modal.config.data.peek()).toMatchObject({ configured: true, clusterName: 'Cluster0' });

    // The prefill is one-shot — `firstValue()`, not an effect keyed on the data — so a SECOND
    // answer, naming a different project, does not walk over what the user has typed. (An
    // effect keyed on `config.data` would: that is the bug the one-shot seed exists to avoid.)
    modal.projectId.set('proj-edited');
    harness.faults.clear();
    harness.faults.answerAlways('atlas.getConfigState', {
      configured: true,
      authType: 'api-key',
      projectId: 'proj-other',
      clusterName: 'Cluster9'
    });
    await atlasConfigQuery.invalidate(target.connectionId);
    await waitFor(() => modal.config.data.peek()?.clusterName === 'Cluster9', {
      label: 'a second answer'
    });
    expect(modal.projectId.peek()).toBe('proj-edited');
    await closeModal();

    // Configured with no project id is the third arm of the same guard: nothing to prefill.
    harness.faults.clear();
    harness.faults.answerAlways('atlas.getConfigState', { configured: true, authType: 'api-key' });
    await atlasConfigQuery.invalidate(target.connectionId);
    const bare = await open();
    await waitFor(() => bare.config.data.peek() !== undefined, { label: 'the bare config' });
    expect(bare.projectId.peek()).toBe('');
  }, 60_000);

  it('leaves the form empty when the read fails', async () => {
    // A connection this file has not read yet: the cases above left an answer in the cache for
    // theirs (trap 27), and a failed refetch keeps that answer, so the prefill would read it.
    const fresh = await addConnection(harness.trpc, {
      name: 'atlas-read-fails',
      uri: `mongodb://127.0.0.1:27025/${fixture.dbName}`
    });
    await harness.root.api.refetchConnections();
    // F — the credential store has no failure a test can cause. The read is the prefill's
    // `firstValue().catch()` arm, whose whole job is to leave the field empty.
    harness.faults.failNext(
      'atlas.getConfigState',
      serverErrorResponse('the credential store could not be read')
    );

    const modal = await openModal<AtlasApi, 'atlas-api-keys'>(harness, 'atlas-api-keys', {
      connectionId: fresh.id,
      connectionName: 'atlas-read-fails'
    });
    await waitFor(() => modal.config.error.peek() !== undefined, { label: 'the failed read' });
    expect(String(modal.config.error.peek())).toContain('the credential store could not be read');
    expect(modal.projectId.peek()).toBe('');
    expect(modal.config.data.peek()).toBeUndefined();
    // No unhandled rejection escaped the prefill, which is the point of its `.catch`.
  }, 60_000);
});

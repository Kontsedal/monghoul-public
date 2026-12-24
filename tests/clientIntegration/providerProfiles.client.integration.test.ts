import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  startSharedSidecar,
  stopSharedSidecar
} from '@tests/clientIntegration/harness';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

/**
 * The providerProfiles routes over the real wire: what the renderer receives when a save names a
 * revision the profile no longer has.
 */

let harness: IntegrationHarness;

beforeAll(async () => {
  await startSharedSidecar();
}, 90_000);

afterAll(async () => {
  await stopSharedSidecar();
});

afterEach(async () => {
  await harness?.dispose();
});

describe('a stale save over the wire', () => {
  it('answers CONFLICT with its text and the stable code PROFILE_CONFLICT in its data', async () => {
    harness = await createIntegrationHarness({ isolate: true });
    const { trpc } = harness;
    const profile = (name: string, timeout?: number) =>
      toMongoProfileInput({ name, uri: 'mongodb://127.0.0.1:1', ...(timeout ? { timeout } : {}) });
    const { id } = await trpc.providerProfiles.create.mutate({ profile: profile('Wire') });
    await trpc.providerProfiles.update.mutate({
      connectionId: id,
      expectedConfigRevision: 1,
      profile: profile('Wire', 9000)
    });

    let caught: { message?: string; data?: { code?: string; appCode?: string } } = {};
    try {
      await trpc.providerProfiles.update.mutate({
        connectionId: id,
        expectedConfigRevision: 1,
        profile: profile('Wire')
      });
    } catch (error) {
      caught = error as typeof caught;
    }

    expect(caught.message).toBe(
      'The connection changed in another window. Reopen it to see the change.'
    );
    expect([caught.data?.code, caught.data?.appCode]).toEqual(['CONFLICT', 'PROFILE_CONFLICT']);
  });

  it('a taken name is CONFLICT with no app code, so the two are told apart', async () => {
    harness = await createIntegrationHarness({ isolate: true });
    const { trpc } = harness;
    await trpc.providerProfiles.create.mutate({
      profile: toMongoProfileInput({ name: 'Twice', uri: 'mongodb://127.0.0.1:1' })
    });

    let caught: { data?: { code?: string; appCode?: string } } = {};
    try {
      await trpc.providerProfiles.create.mutate({
        profile: toMongoProfileInput({ name: 'Twice', uri: 'mongodb://127.0.0.1:2' })
      });
    } catch (error) {
      caught = error as typeof caught;
    }

    expect([caught.data?.code, caught.data?.appCode]).toEqual(['CONFLICT', undefined]);
  });
});

/**
 * Aborts over the real link chain and a real sidecar.
 *
 * The abort link makes an aborted call reject as an abort Olas reads, so a `refetch()` that a
 * newer one supersedes does not reject at once while the newer fetch is still on the wire, and
 * the root does not log the abort as an uncaught error.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml) and `bun run test:client:integration`.
 */
import { isAbortError } from '@kontsedal/olas-core';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { logger } from '@renderer/utils/logger';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar
} from '@tests/clientIntegration/harness';
import { MONGO_URI } from '@tests/clientIntegration/mongo';
import { addConnection } from '@tests/clientIntegration/profileRoutes';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

let harness: IntegrationHarness;

beforeAll(async () => {
  harness = await createIntegrationHarness();
});

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
});

describe('an aborted call over the app’s link chain', () => {
  it('rejects at once with an error Olas reads as an abort, and its batch partner answers', async () => {
    const controller = new AbortController();
    const aborted = harness.trpc.tab.search
      .query({ status: 'active', limit: 5 }, { signal: controller.signal })
      .then(
        () => 'answered',
        (error: unknown) => error
      );
    const partner = harness.trpc.tab.search.query({ status: 'active', limit: 5 });

    controller.abort();

    expect(isAbortError(await aborted)).toBe(true);
    expect(Array.isArray(await partner)).toBe(true);
  });

  it('a superseded re-read settles with the newer read, and the root logs no error', async () => {
    const errors = vi.spyOn(logger, 'error');
    try {
      const first = harness.root.api.refetchConnections();
      const second = harness.root.api.refetchConnections();

      await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
      expect(harness.root.api.connections.peek()).toBeDefined();

      expect(errors).not.toHaveBeenCalledWith(
        'olas: uncaught controller error',
        expect.anything(),
        expect.anything()
      );
    } finally {
      errors.mockRestore();
    }
  });

  it('a re-read resolves once its data landed, and swallows a failure', async () => {
    await addConnection(harness.trpc, { name: 'abort-reread', uri: MONGO_URI });
    // A list emptied by hand is the sidecar's again when the re-read resolves.
    bindFor(harness.trpc, profilesQuery).setData(() => []);
    await harness.root.api.refetchConnections();
    expect(harness.root.api.connections.peek()?.length ?? 0).toBeGreaterThan(0);

    // A failed re-read is swallowed: the caller's own write worked. Every attempt fails, because
    // the root retries a read once.
    harness.faults.failAlways('providerProfiles.list', new Error('sidecar busy'));
    try {
      await expect(harness.root.api.refetchConnections()).resolves.toBeUndefined();
    } finally {
      harness.faults.clear();
    }
  });
});

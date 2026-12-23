/**
 * The Redis key facts over the app's own tRPC link chain: a page of 200 long keys reaches the
 * route. As a query, the keys went in the URL, and the sidecar's server refused a URL over about 16
 * KiB, so the client got no answer it could read. The profile points at a port with no server, so
 * the route answers a connection error: that error is the proof the request arrived. Needs `bun run
 * test:client:integration`.
 */

import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar
} from '@tests/clientIntegration/harness';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let harness: IntegrationHarness;

beforeAll(async () => {
  harness = await createIntegrationHarness();
}, 180_000);

afterAll(async () => {
  await harness.dispose();
  await stopSharedSidecar();
});

describe('the Redis key facts over the wire', () => {
  it('200 keys of 200 bytes reach the route and answer its error, not a transport failure', async () => {
    const { id } = await harness.trpc.providerProfiles.create.mutate({
      profile: {
        providerId: 'redis',
        name: `rd-facts-${Math.random().toString(36).slice(2, 8)}`,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        // A saved empty password: a profile that saves none would ask for one first.
        savePassword: true,
        config: {
          version: 1,
          host: '127.0.0.1',
          // No server listens here.
          port: 1,
          database: 0,
          username: '',
          tls: { mode: 'disable' },
          connectTimeoutMs: 1000,
          queryTimeoutMs: 5000,
          accessMode: 'read-write',
          keySeparator: ':',
          scanCount: 500,
          databaseFilter: 'with-keys'
        },
        secrets: { password: { action: 'clear' }, sshPassword: { action: 'clear' } }
      }
    });
    const keys = Array.from({ length: 200 }, (_, i) =>
      Buffer.from(`app:cache:v2:product:${String(i).padStart(4, '0')}:${'r'.repeat(170)}`).toString(
        'base64'
      )
    );
    const error = await harness.trpc.providerCatalog.redisKeyFacts
      .mutate({ connectionId: id, database: 0, keys, sizes: false })
      .then(
        () => null,
        (caught: unknown) => caught as { message: string; data?: { code?: string } }
      );
    expect(error?.data?.code).toBe('BAD_REQUEST');
    // A catalog read words a lost connection as Test does.
    expect(error?.message).toContain('Cannot reach the Redis server at 127.0.0.1:1');
  });
});

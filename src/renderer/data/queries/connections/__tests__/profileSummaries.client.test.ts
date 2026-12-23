/**
 * The profile records' read writes the summaries. The write is the server's whole answer: it
 * leaves no optimistic write pending, and an older read of the summaries still in flight does not
 * land over it.
 */
import { createQuery, createRoot, defineController, queryEngine } from '@kontsedal/olas-core';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { registerRootQueries } from '@renderer/data/queries/rootQueries';
import { createAppEvents } from '@renderer/platform/events';
import { createFakeDeps } from '@tests/helpers/client/fakeDeps';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { afterEach, describe, expect, it } from 'vitest';

const roots: Array<{ dispose(): void }> = [];

afterEach(() => {
  for (const root of roots.splice(0)) root.dispose();
});

function fixture() {
  const fake = createFakeTrpc();
  fake.answers.set('providerProfiles.list', []);
  const root = createRoot(
    defineController((ctx) => ({
      summaries: createQuery(ctx, providerProfilesListQuery, { key: () => [] as [] })
    })),
    {
      deps: { ...createFakeDeps().deps, events: createAppEvents(), trpc: fake.client } as never,
      queries: queryEngine({ defaults: { retry: false } })
    }
  );
  registerRootQueries(fake.client, root);
  roots.push(root);
  return { root, fake };
}

describe('the summaries the records read writes', () => {
  it('keeps every profile of the list, the unavailable ones too', async () => {
    const { root, fake } = fixture();
    await root.api.summaries.firstValue();
    const rows = [
      { id: 'a', name: 'A', providerId: 'mongodb', availability: 'available' },
      { id: 'kv', name: 'KV', providerId: 'test-kv', availability: 'unsupported' }
    ];
    fake.answers.set('providerProfiles.list', rows);
    fake.answers.set('providerProfiles.get', () => Promise.resolve(null));

    await root.bindQuery(profilesQuery).prefetch();

    // The connection modal's name check and the navigation host's prune read the unavailable
    // rows too.
    expect(root.api.summaries.data.peek()).toEqual(rows);
  });

  it('leaves no optimistic write pending', async () => {
    const { root } = fixture();
    await root.api.summaries.firstValue();

    await root.bindQuery(profilesQuery).prefetch();

    expect(root.api.summaries.hasPendingMutations.peek()).toBe(false);
  });

  it('keeps an older read of the summaries from bringing a deleted profile back', async () => {
    const { root, fake } = fixture();
    await root.api.summaries.firstValue();
    let answerOld!: (rows: unknown[]) => void;
    fake.answers.set(
      'providerProfiles.list',
      () =>
        new Promise((resolve) => {
          answerOld = resolve;
        })
    );
    const olderRead = root.api.summaries.refetch().catch(() => undefined);
    await Promise.resolve();

    // The records read the newer list, in which the profile is gone.
    fake.answers.set('providerProfiles.list', []);
    await root.bindQuery(profilesQuery).prefetch();
    expect(root.api.summaries.data.peek()).toEqual([]);

    answerOld([
      { id: 'deleted', name: 'Deleted', providerId: 'mongodb', availability: 'available' }
    ]);
    await olderRead;
    expect(root.api.summaries.data.peek()).toEqual([]);
  });
});

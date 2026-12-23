import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import { featureProfile } from '@sidecar/providers/mongodb/client/featureEntry';
import type { MongoFeatures, MongoStatsFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import {
  createProviderRegistry,
  MONGODB_PROVIDER,
  providerRegistry
} from '@sidecar/providers/providerRegistry';
import {
  ProfileNotFoundError,
  ProviderCapabilityError,
  ProviderUnavailableError
} from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';

/**
 * The first thing a feature entry does: the provider check and the feature lookup run before the
 * decoded profile is read, so a refused profile reaches no driver.
 */

const stats = {} as MongoStatsFeature;
const features: MongoFeatures = { stats };
const profile = { id: 'p1', name: 'p1', uri: 'mongodb://h', databases: [] } as ConnectionData;

function deps(providerId: string | undefined, registry = providerRegistry) {
  const reads: string[] = [];
  return {
    reads,
    deps: {
      features,
      registry,
      providerOf: async () => providerId,
      connectionService: {
        getById: async (id: string) => {
          reads.push(id);
          return id === 'p1' ? profile : undefined;
        }
      }
    }
  };
}

describe('featureProfile', () => {
  it('returns the decoded profile and the typed feature', async () => {
    const { deps: d, reads } = deps('mongodb');
    const resolved = await featureProfile(d, 'p1', 'stats');
    expect(resolved.connection).toBe(profile);
    expect(resolved.feature).toBe(stats);
    expect(reads).toEqual(['p1']);
  });

  it('a missing profile throws ProfileNotFoundError before any read', async () => {
    const { deps: d, reads } = deps(undefined);
    expect(await rejection(featureProfile(d, 'gone', 'stats'))).toBeInstanceOf(
      ProfileNotFoundError
    );
    expect(reads).toEqual([]);
  });

  it('a profile of a provider this build does not register is refused before the read', async () => {
    const { deps: d, reads } = deps('test-unknown');
    expect(await rejection(featureProfile(d, 'p1', 'stats'))).toBeInstanceOf(
      ProviderUnavailableError
    );
    expect(reads).toEqual([]);
  });

  it('a provider without the feature answers CAPABILITY_UNAVAILABLE before the read', async () => {
    const registry = createProviderRegistry([
      MONGODB_PROVIDER,
      { id: 'test-kv', displayName: 'Key-value', features: ['catalog'] }
    ]);
    const { deps: d, reads } = deps('test-kv', registry);
    expect(await rejection(featureProfile(d, 'p1', 'stats'))).toBeInstanceOf(
      ProviderCapabilityError
    );
    expect(reads).toEqual([]);
  });

  it("another provider that lists the feature is refused: the map holds MongoDB's", async () => {
    const registry = createProviderRegistry([
      MONGODB_PROVIDER,
      { id: 'test-kv', displayName: 'Key-value', features: ['catalog', 'stats'] }
    ]);
    const { deps: d, reads } = deps('test-kv', registry);
    expect(await rejection(featureProfile(d, 'p1', 'stats'))).toBeInstanceOf(
      ProviderCapabilityError
    );
    expect(reads).toEqual([]);
  });

  it('a feature the map lacks is refused, though the provider lists it', async () => {
    const { deps: d } = deps('mongodb');
    expect(await rejection(featureProfile({ ...d, features: {} }, 'p1', 'schema'))).toBeInstanceOf(
      ProviderCapabilityError
    );
  });

  it('a profile that went between the two reads is not found', async () => {
    const { deps: d } = deps('mongodb');
    expect(await rejection(featureProfile(d, 'p2', 'stats'))).toBeInstanceOf(ProfileNotFoundError);
  });
});

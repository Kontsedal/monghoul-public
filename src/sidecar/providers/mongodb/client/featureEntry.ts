/**
 * The first thing a native feature's entry does.
 *
 * A tRPC route or an MCP tool names the feature it serves. `featureProfile` reads the profile's
 * provider, looks the feature up in the provider's map, and only then reads the decoded profile.
 * So a profile of another provider, or of a provider without the feature, is refused before any
 * driver, worker, tunnel or file work. A missing profile throws ProfileNotFoundError, and each
 * transport turns it into its own "not found" answer.
 */
import type { ConnectionData } from '@shared/connectionTypes';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { type ProviderRegistry, providerRegistry, requireFeature } from '../../providerRegistry';
import { ProfileNotFoundError, ProviderCapabilityError } from '../../providerUnavailable';
import type { MongoFeatures } from '../mongodbFeatures';

export interface FeatureEntryDeps {
  features: MongoFeatures;
  providerOf(connectionId: string): Promise<string | undefined>;
  connectionService: { getById(connectionId: string): Promise<ConnectionData | undefined> };
  /** The registry of this build when absent. */
  registry?: ProviderRegistry;
}

/** The profile and its typed feature, or a refusal before any work. */
export async function featureProfile<K extends keyof MongoFeatures>(
  deps: FeatureEntryDeps,
  connectionId: string,
  name: K
): Promise<{ connection: ConnectionData; feature: NonNullable<MongoFeatures[K]> }> {
  const providerId = await deps.providerOf(connectionId);
  if (providerId === undefined) throw new ProfileNotFoundError(connectionId);
  const feature = requireFeature(
    deps.features,
    deps.registry ?? providerRegistry,
    connectionId,
    providerId,
    name
  );
  // The map holds MongoDB's implementations. Another provider that registers a feature of the
  // same name (PostgreSQL's `databaseMap`) serves it through its own seam.
  if (providerId !== MONGODB_PROVIDER_ID) {
    throw new ProviderCapabilityError(connectionId, providerId, name);
  }
  const connection = await deps.connectionService.getById(connectionId);
  if (!connection) throw new ProfileNotFoundError(connectionId);
  return { connection, feature };
}

/** The configuration revision an operation read, so an edit of the client stops it. */
export function revisionOf(connection: ConnectionData): { configRevision?: number } {
  return connection.configRevision === undefined
    ? {}
    : { configRevision: connection.configRevision };
}

/**
 * The providers this build registers. The registry is static: a provider
 * is registered in code, never from saved data.
 *
 * A provider is an ID, a name and its optional features. The registry assumes nothing about SQL,
 * databases, a tree, a row limit or tabular output: the test registry adds a key-value provider
 * with none of them. A provider that does not register a feature has no stub for it, and a route
 * that needs it answers CAPABILITY_UNAVAILABLE.
 */
import {
  CLICKHOUSE_DISPLAY_NAME,
  CLICKHOUSE_PROVIDER_ID,
  MONGODB_PROVIDER_ID,
  POSTGRESQL_DISPLAY_NAME,
  POSTGRESQL_PROVIDER_ID,
  type ProviderChoice,
  REDIS_DISPLAY_NAME,
  REDIS_PROVIDER_ID,
  SQLITE_DISPLAY_NAME,
  SQLITE_PROVIDER_ID
} from '@shared/providers/providerTypes';
import { logger } from '../platform/logger';
import { ProviderCapabilityError, ProviderUnavailableError } from './providerUnavailable';

/** An optional provider feature. A provider registers the ones it implements. */
export type ProviderFeature =
  | 'catalog'
  | 'preview'
  | 'generated'
  | 'stream'
  | 'schema'
  | 'stats'
  | 'collectionAdmin'
  | 'users'
  | 'monitoring'
  | 'atlas'
  | 'databaseMap'
  | 'transfer';

export interface ProviderDescriptor {
  /** The value of `connections.provider_id`: lower case, a letter first, then letters, digits or `-`. */
  id: string;
  displayName: string;
  /** The optional features the provider implements. None: the provider has no optional feature. */
  features?: readonly ProviderFeature[];
}

export interface ProviderRegistry {
  /** The registered IDs, in registration order. */
  readonly ids: readonly string[];
  /**
   * Whether this build registers the provider a stored `provider_id` names. A reader still decodes
   * only its own provider: `ConnectionsRepository` reads MongoDB rows only.
   */
  has(id: string): boolean;
  /** Whether the provider registers the feature; false for a provider this build does not know. */
  hasFeature(id: string, feature: ProviderFeature): boolean;
  /** The provider's features in registration order; none for a provider this build does not know. */
  featuresOf(id: string): readonly ProviderFeature[];
  /** The registered providers' IDs and names, in registration order. */
  choices(): ProviderChoice[];
}

const PROVIDER_ID = /^[a-z][a-z0-9-]*$/;

/** Builds a registry. A malformed or repeated ID is a programming error, so it throws. */
export function createProviderRegistry(providers: readonly ProviderDescriptor[]): ProviderRegistry {
  const ids: string[] = [];
  for (const provider of providers) {
    if (!PROVIDER_ID.test(provider.id)) throw new Error(`Invalid provider ID: ${provider.id}`);
    if (ids.includes(provider.id)) throw new Error(`Provider ${provider.id} is registered twice`);
    ids.push(provider.id);
  }
  const registered = new Set(ids);
  const features = new Map(providers.map((provider) => [provider.id, provider.features ?? []]));
  return {
    ids,
    has: (id) => registered.has(id),
    hasFeature: (id, feature) => features.get(id)?.includes(feature) ?? false,
    featuresOf: (id) => features.get(id) ?? [],
    choices: () => providers.map(({ id, displayName }) => ({ id, displayName }))
  };
}

/**
 * Checks, before any work, that a profile's provider implements a feature. A provider this build
 * does not register answers PROVIDER_UNAVAILABLE; one without the feature answers
 * CAPABILITY_UNAVAILABLE.
 */
export function requireProviderFeature(
  registry: ProviderRegistry,
  connectionId: string,
  providerId: string,
  feature: ProviderFeature
): void {
  if (!registry.has(providerId)) throw new ProviderUnavailableError(connectionId, providerId);
  if (!registry.hasFeature(providerId, feature)) {
    throw new ProviderCapabilityError(connectionId, providerId, feature);
  }
}

/**
 * The typed implementation of a feature, after the same check as `requireProviderFeature`: an
 * entry resolves its feature before any driver, worker, tunnel or file work. Generic over the map, so the MongoDB map and a test map share it. No
 * `invoke(name, args)`: the map's keys and types are fixed at compile time.
 */
export function requireFeature<
  FeatureMap extends Partial<Record<ProviderFeature, unknown>>,
  K extends keyof FeatureMap & ProviderFeature
>(
  map: FeatureMap,
  registry: ProviderRegistry,
  connectionId: string,
  providerId: string,
  feature: K
): NonNullable<FeatureMap[K]> {
  requireProviderFeature(registry, connectionId, providerId, feature);
  const implementation = map[feature];
  // A registered feature with no implementation in the map is a programming error.
  if (implementation === undefined || implementation === null) {
    logger.error({ providerId, feature }, 'A registered feature has no implementation');
    throw new ProviderCapabilityError(connectionId, providerId, feature);
  }
  return implementation as NonNullable<FeatureMap[K]>;
}

/**
 * The refusal of a MongoDB path for another provider's profile: a provider this
 * build registers is named as one, an unknown one as unregistered. The code is PROVIDER_UNAVAILABLE
 * in both cases.
 */
export function mongodbOnlyRefusal(
  registry: ProviderRegistry,
  connectionId: string,
  providerId: string
): ProviderUnavailableError {
  return new ProviderUnavailableError(
    connectionId,
    providerId,
    registry.has(providerId) ? 'mongodb-only' : 'unregistered'
  );
}

export const MONGODB_PROVIDER = {
  id: MONGODB_PROVIDER_ID,
  displayName: 'MongoDB',
  features: [
    'catalog',
    'schema',
    'stats',
    'collectionAdmin',
    'preview',
    'generated',
    'stream',
    'monitoring',
    'users',
    'atlas',
    'databaseMap',
    'transfer'
  ]
} as const satisfies ProviderDescriptor;

export const POSTGRESQL_PROVIDER = {
  id: POSTGRESQL_PROVIDER_ID,
  displayName: POSTGRESQL_DISPLAY_NAME,
  // The Database Map from the catalog; a table's export.
  // Schema Analysis of a table's sample. The Cluster Monitor's sample.
  features: ['catalog', 'databaseMap', 'transfer', 'schema', 'monitoring']
} as const satisfies ProviderDescriptor;

/** ClickHouse. The connection modal lists it only when the renderer has its form. */
export const CLICKHOUSE_PROVIDER = {
  id: CLICKHOUSE_PROVIDER_ID,
  displayName: CLICKHOUSE_DISPLAY_NAME,
  // The Database Map with Likely lines and Scan only, since ClickHouse has no foreign keys.
  // A table's export and Schema Analysis.
  // The Cluster Monitor's server.
  features: ['catalog', 'databaseMap', 'transfer', 'schema', 'monitoring']
} as const satisfies ProviderDescriptor;

/**
 * SQLite. The connection modal lists it only when the renderer has its form. The catalog: the
 * file's listing, details, DDL and pins. Transfer: export, import and Generate
 * Data. Schema: a table's or view's Schema Analysis. The Database Map.
 */
export const SQLITE_PROVIDER = {
  id: SQLITE_PROVIDER_ID,
  displayName: SQLITE_DISPLAY_NAME,
  features: ['catalog', 'databaseMap', 'transfer', 'schema']
} as const satisfies ProviderDescriptor;

/** Redis. The connection modal lists it only when the renderer has its form. */
export const REDIS_PROVIDER = {
  id: REDIS_PROVIDER_ID,
  displayName: REDIS_DISPLAY_NAME,
  // `monitoring`: the Cluster Monitor on INFO, CLIENT LIST and SLOWLOG.
  features: ['catalog', 'monitoring']
} as const satisfies ProviderDescriptor;

/** The registry of every build: MongoDB, PostgreSQL, ClickHouse, SQLite and Redis, in that order. */
export const providerRegistry: ProviderRegistry = createProviderRegistry([
  MONGODB_PROVIDER,
  POSTGRESQL_PROVIDER,
  CLICKHOUSE_PROVIDER,
  SQLITE_PROVIDER,
  REDIS_PROVIDER
]);

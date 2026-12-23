/** The provider features an MCP tool may use. */
import { type ProviderFeature, providerRegistry } from '../../providers/providerRegistry';

/**
 * The features MCP serves of each engine: every registered one of MongoDB, and of every other
 * engine only those its tools serve. A feature with no tool behind it would be a promise
 * `server_info` and `resource_describe` break: no tool exports a SQL table, so `transfer` is not
 * PostgreSQL's here.
 */
const MCP_FEATURES: Readonly<Record<string, readonly ProviderFeature[] | 'all'>> = {
  mongodb: 'all',
  postgresql: ['catalog', 'databaseMap'],
  clickhouse: ['catalog', 'databaseMap'],
  // No SQLite tool exports, imports or analyzes.
  sqlite: ['catalog', 'databaseMap'],
  // Redis's database list.
  redis: ['catalog']
};

export function mcpFeaturesOf(providerId: string): readonly ProviderFeature[] {
  const served = MCP_FEATURES[providerId];
  if (served === undefined) return [];
  const registered = providerRegistry.featuresOf(providerId);
  return served === 'all' ? registered : registered.filter((feature) => served.includes(feature));
}

export function mcpHasFeature(providerId: string, feature: ProviderFeature): boolean {
  return mcpFeaturesOf(providerId).includes(feature);
}

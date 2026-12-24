/**
 * The runtime's one command provider table, as `sql/run/sqlProviderTable.ts`
 * for SQL: each command engine this build registers, with the parts the runtime built for it,
 * then the adapters a test adds, such as the key-value test engine. Redis's adapter comes from
 * `redisCommandAdapter.ts`, so this file names no provider ID.
 */
import type { ProviderRegistry } from '../providerRegistry';
import {
  type CommandProviderAdapter,
  type CommandProviders,
  createCommandProviders
} from './commandProviders';
import { type RedisRunDeps, redisCommandAdaptersOf } from './redisCommandAdapter';

export interface CommandProviderTableParts {
  /** The registry: Redis's adapter joins when it holds Redis, as the SQL table does. */
  registry: ProviderRegistry;
  /** Redis's run deps; none leaves Redis's adapter with no run. */
  redis?: RedisRunDeps;
  /** Adapters a test adds. */
  extra?: readonly CommandProviderAdapter[];
}

/** The table of the command engines the registry holds, then the extra adapters. */
export function createCommandProviderTable(parts: CommandProviderTableParts): CommandProviders {
  return createCommandProviders([
    ...redisCommandAdaptersOf(parts.registry, parts.redis),
    ...(parts.extra ?? [])
  ]);
}

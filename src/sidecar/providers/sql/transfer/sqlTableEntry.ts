/**
 * The first checks of a route that reads a SQL table (an export, a Schema
 * Analysis): the table the request names, and the profile's engine, feature, reader and profile,
 * all before any read or file. A profile of another engine, or of an engine with no such feature,
 * is refused first.
 */
import type { BrowseLocator } from '@shared/providers/providerTab';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { clickhouseLocatorSchema } from '../../clickhouse/catalog/clickhouseLocator';
import { postgresqlLocatorSchema } from '../../postgresql/contract/postgresqlLocator';
import {
  type ProviderFeature,
  type ProviderRegistry,
  providerRegistry,
  requireProviderFeature
} from '../../providerRegistry';
import { ProfileNotFoundError, ProviderCapabilityError } from '../../providerUnavailable';
import { sqliteLocatorSchema } from '../../sqlite/catalog/sqliteLocator';
import type { SqlTableReader } from './sqlTableReader';

/** A SQL profile as a log row and an operation name it. */
export interface SqlProfileRef {
  id: string;
  name: string;
  configRevision: number;
}

export interface SqlTableEntryDeps {
  /** One reader per SQL engine of this build. */
  readers: readonly SqlTableReader[];
  providerOf(connectionId: string): Promise<string | undefined>;
  /** The profile's name and revision; a profile that is gone has none. */
  profileOf(connectionId: string): Promise<{ name: string; configRevision: number } | undefined>;
  registry?: ProviderRegistry;
}

/** The SQL engines whose tables the transfer and Schema routes read. */
export type SqlTableEngine = 'postgresql' | 'clickhouse' | 'sqlite';

const SQL_TABLE_ENGINES = new Set<string>(['postgresql', 'clickhouse', 'sqlite']);

export interface SqlTableEntry {
  reader: SqlTableReader;
  profile: SqlProfileRef;
  providerId: SqlTableEngine;
}

const PG_RELATIONS = new Set(['table', 'view', 'materialized-view', 'foreign-table']);

/**
 * The table a request names, or a refusal: a database, a PostgreSQL sequence, type or routine, a
 * SQLite index or trigger is none, and a ClickHouse dictionary is refused with `dictionaryText`.
 */
export function sqlTableOf(
  locator: unknown,
  texts: { verb: string; dictionary: string }
): BrowseLocator {
  const wrongKind = `${texts.verb} a table, a view or a materialized view.`;
  const parsed = z
    .union([postgresqlLocatorSchema, clickhouseLocatorSchema, sqliteLocatorSchema])
    .safeParse(locator);
  if (!parsed.success || parsed.data.kind === 'database' || !('name' in parsed.data)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: wrongKind });
  }
  const table = parsed.data;
  if (table.providerId === 'clickhouse' && table.kind === 'dictionary') {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: texts.dictionary });
  }
  if (table.providerId === 'postgresql' && !PG_RELATIONS.has(table.kind)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: wrongKind });
  }
  if (table.providerId === 'sqlite' && table.kind !== 'table' && table.kind !== 'view') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: wrongKind });
  }
  return table as BrowseLocator;
}

/** A read's error as the request's answer: the server's text. */
export function refusalOf(error: unknown): TRPCError {
  if (error instanceof TRPCError) return error;
  const message = error instanceof Error && error.message !== '' ? error.message : String(error);
  return new TRPCError({ code: 'BAD_REQUEST', message, cause: error });
}

/**
 * The entry of a route of `feature` with one handler per engine (a reader, an import's writer):
 * the profile's handler and profile, or a refusal.
 */
export function sqlEngineEntry<T extends { providerId: string }>(
  handlers: readonly T[],
  deps: Omit<SqlTableEntryDeps, 'readers'>,
  feature: ProviderFeature
) {
  const byEngine = new Map(handlers.map((handler) => [handler.providerId, handler]));
  const registry = deps.registry ?? providerRegistry;
  return async (
    connectionId: string,
    providerOfTable?: string
  ): Promise<{ handler: T; profile: SqlProfileRef; providerId: SqlTableEngine }> => {
    const providerId = await deps.providerOf(connectionId);
    if (providerId === undefined) {
      const cause = new ProfileNotFoundError(connectionId);
      throw new TRPCError({ code: 'NOT_FOUND', message: cause.message, cause });
    }
    requireProviderFeature(registry, connectionId, providerId, feature);
    // MongoDB's routes are their own (`export.exportToCSV`, `connectionTree.analyzeSchema`).
    const handler = byEngine.get(providerId);
    if (!handler || !SQL_TABLE_ENGINES.has(providerId)) {
      throw new ProviderCapabilityError(connectionId, providerId, feature);
    }
    if (providerOfTable !== undefined && providerOfTable !== providerId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: "The table is not of this connection's engine."
      });
    }
    const view = await deps.profileOf(connectionId);
    if (!view) {
      const cause = new ProfileNotFoundError(connectionId);
      throw new TRPCError({ code: 'NOT_FOUND', message: cause.message, cause });
    }
    return {
      handler,
      profile: { id: connectionId, ...view },
      providerId: providerId as SqlTableEngine
    };
  };
}

/** The entry of a route of `feature`: the profile's reader and profile, or a refusal. */
export function sqlTableEntry(deps: SqlTableEntryDeps, feature: ProviderFeature) {
  const entry = sqlEngineEntry(deps.readers, deps, feature);
  return async (connectionId: string, providerOfTable?: string): Promise<SqlTableEntry> => {
    const { handler, profile, providerId } = await entry(connectionId, providerOfTable);
    return { reader: handler, profile, providerId };
  };
}

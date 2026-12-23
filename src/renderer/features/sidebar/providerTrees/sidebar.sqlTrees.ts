/**
 * Every SQL engine's part of the connection tree behind one API: PostgreSQL's tree
 * (`sidebar.postgresqlTree.ts`), ClickHouse's (`sidebar.clickhouseTree.ts`), SQLite's
 * (`sidebar.sqliteTree.ts`) and Redis's (`sidebar.redisTree.ts`). The sidebar's row gestures,
 * menus, drag and hover read this one object, so every engine's row takes the same paths. A row ID
 * or a connection belongs to one engine's tree; each call asks PostgreSQL's tree first, then
 * ClickHouse's, SQLite's and Redis's. The calls are the engine list's
 * (`sidebar.providerTrees.ts`); this file builds the entries and keeps the trees by name.
 */
import type { Ctx } from '@kontsedal/olas-core';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { RedisLocator } from '@shared/providers/redis/redisLocator';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { isClickhouseTarget } from '../menu/sidebar.clickhouseMenu';
import { isPostgresqlTarget } from '../menu/sidebar.postgresqlMenu';
import { isRedisTarget } from '../menu/sidebar.redisMenu';
import { isSqliteTarget } from '../menu/sidebar.sqliteMenu';
import type {
  ClickhouseMenuTarget,
  PostgresqlMenuTarget,
  RedisMenuTarget,
  SqliteMenuTarget
} from '../sidebar.targets';
import { type ClickhouseTree, createClickhouseTree } from './clickhouse/sidebar.clickhouseTree';
import {
  createPostgresqlTree,
  type PostgresqlTree,
  type PostgresqlTreeCollaborators
} from './postgresql/sidebar.postgresqlTree';
import { createRedisTree, type RedisTree } from './redis/sidebar.redisTree';
import { createProviderTrees, type ProviderTrees } from './sidebar.providerTrees';
import type { SqlRootRows } from './sidebar.sqlRows';
import { createSqliteTree, type SqliteTree } from './sqlite/sidebar.sqliteTree';

/** A SQL row's menu target, every engine's. */
export type SqlMenuTarget =
  PostgresqlMenuTarget | ClickhouseMenuTarget | SqliteMenuTarget | RedisMenuTarget;

/** A locator of every engine in the list. */
type SqlLocator = PostgresqlLocator | ClickhouseLocator | SqliteLocator | RedisLocator;

/**
 * Each SQL root with its rows (`roots`), the section's profile count, whether a row is a SQL
 * root or catalog row (`owns`, which the MongoDB handlers must skip), and the other calls, over
 * the SQL engines' list; with each tree by name.
 */
export interface SqlTrees extends ProviderTrees<SqlMenuTarget, SqlLocator, SqlRootRows> {
  readonly postgresql: PostgresqlTree;
  readonly clickhouse: ClickhouseTree;
  /** Absent in a test that builds two engines' trees. */
  readonly sqlite?: SqliteTree;
  /** Absent in a test that builds no Redis tree. */
  readonly redis?: RedisTree;
}

/** The trees of every SQL engine over one set of collaborators, behind one API. */
export function buildSqlTrees(ctx: Ctx, collaborators: PostgresqlTreeCollaborators): SqlTrees {
  return createSqlTrees(
    createPostgresqlTree(ctx, collaborators),
    createClickhouseTree(ctx, collaborators),
    createSqliteTree(ctx, collaborators),
    createRedisTree(ctx, collaborators)
  );
}

export function createSqlTrees(
  postgresql: PostgresqlTree,
  clickhouse: ClickhouseTree,
  sqlite?: SqliteTree,
  redis?: RedisTree
): SqlTrees {
  // PostgreSQL's tree is first: it takes a target or a locator no other entry owns.
  const list = createProviderTrees<SqlMenuTarget, SqlLocator, SqlRootRows>([
    { providerId: 'postgresql', tree: postgresql, ownsTarget: isPostgresqlTarget },
    { providerId: 'clickhouse', tree: clickhouse, ownsTarget: isClickhouseTarget },
    {
      providerId: 'sqlite',
      tree: sqlite,
      ownsTarget: isSqliteTarget,
      missing: 'This build shows no SQLite tree.'
    },
    {
      providerId: 'redis',
      tree: redis,
      ownsTarget: isRedisTarget,
      missing: 'This build shows no Redis tree.'
    }
  ]);
  return {
    ...list,
    postgresql,
    clickhouse,
    ...(sqlite ? { sqlite } : {}),
    ...(redis ? { redis } : {})
  };
}

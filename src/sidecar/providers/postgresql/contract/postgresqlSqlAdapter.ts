/**
 * PostgreSQL's SQL adapter: the run, the editor's analysis, Browse and the
 * source tables of a result, built from the PostgreSQL parts the runtime and the routes already
 * have (`PostgresqlRunDeps`, the catalog, the analysis). A part that is absent leaves the adapter's
 * part absent.
 */
import { DESTRUCTIVE_REASON_LABELS } from '@shared/providers/postgresql/postgresqlAnalysis';
import {
  type PostgresqlBrowse,
  type PostgresqlResourceDescription,
  quoteIdentifier
} from '@shared/providers/postgresql/postgresqlDescription';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { POSTGRESQL_DISPLAY_NAME, POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlAnalysis } from '@shared/providers/sql/sqlAnalysis';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import {
  postgresqlActionStatement,
  type SqlTreeActionId,
  SqlTreeActionRefusal,
  type SqlTreeActionTarget
} from '@shared/providers/sql/sqlTreeAction';
import { TRPCError } from '@trpc/server';
import { RELATION_KINDS } from '../../../workspace/tabs/providerTabData';
import { createBackgroundDescribe } from '../../sql/catalog/backgroundDescribe';
import type { StoredBrowse } from '../../sql/catalog/sqlDescriptionStore';
import type {
  SqlProviderAdapter,
  SqlResultRelations,
  SqlRun,
  SqlRunPlan
} from '../../sql/run/sqlProviders';
import type { PostgresqlServerVersions } from '../client/postgresqlServerVersion';
import type { PostgresqlRunPolicy, PostgresqlRunProfile } from '../run/postgresqlExecutor';
import type { PostgresqlParameterTypes } from '../run/postgresqlParameterTypes';
import { locatorKey, postgresqlLocatorSchema } from './postgresqlLocator';
import { postgresqlRequestSchema } from './postgresqlRequestSchema';
import {
  type PostgresqlRunDeps,
  type PostgresqlRunPlan,
  planPostgresqlRun,
  runPolicyOf
} from './postgresqlRunPlan';
import { postgresqlNamedTargets, postgresqlServerWideRead } from './postgresqlScope';
import { planPostgresqlScript } from './postgresqlScriptPlan';

/** The PostgreSQL catalog parts Browse and the source tables read. */
interface PostgresqlAdapterCatalog extends SqlResultRelations {
  describe(
    connectionId: string,
    locator: Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>,
    signal?: AbortSignal
  ): Promise<PostgresqlResourceDescription>;
  /** The Browse part the last describe stored, read with no server. */
  storedBrowse?(
    connectionId: string,
    locator: Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>
  ): Promise<StoredBrowse<PostgresqlBrowse> | null>;
}

export interface PostgresqlAdapterParts {
  run?: PostgresqlRunDeps;
  catalog?: PostgresqlAdapterCatalog;
  analysis?: {
    analyze(
      input: Parameters<NonNullable<SqlProviderAdapter['analysis']>['analyze']>[0]
    ): Promise<SqlAnalysis>;
  };
  /** The types of a draft's query parameters from the server. */
  parameterTypes?: Pick<PostgresqlParameterTypes, 'describe'>;
  /** The server's version, for the Explain menu. */
  serverVersions?: Pick<PostgresqlServerVersions, 'of'>;
}

/** A plan the PostgreSQL adapter made: its parsed statement is there. */
const pg = (plan: SqlRunPlan): PostgresqlRunPlan => plan as PostgresqlRunPlan;

/** PostgreSQL's run of a statement, from the run deps of the draft route and MCP. */
export function postgresqlSqlRun(
  deps: PostgresqlRunDeps
): SqlRun<PostgresqlRunPolicy, PostgresqlRunProfile> {
  return {
    // A statement of the tab's open transaction plans as one of a script in one transaction:
    // SET and SET LOCAL last in it.
    plan: (source, offsets, options) =>
      planPostgresqlRun(deps.select, source, offsets, {
        ...options,
        ...(options.session
          ? {
              script: {
                transaction: true,
                schema: options.session.schema,
                ...(options.session.open === false ? { alone: true } : {})
              }
            }
          : {})
      }),
    policyOf: (plan, logOrigin, requestRevision, reviewed) =>
      runPolicyOf(pg(plan), logOrigin, requestRevision, reviewed),
    reasons: (plan) =>
      (deps.reasons?.(pg(plan).picked.statement) ?? []).map((code) => ({
        code,
        label: DESTRUCTIVE_REASON_LABELS[code]
      })),
    ...(deps.targets
      ? { targetSchemas: (plan: SqlRunPlan) => deps.targets?.(pg(plan).picked.statement) }
      : {}),
    profile: (connectionId) => deps.profile(connectionId),
    run: (input) => deps.run(input),
    // Scripts: the plan of every statement, and their run on one lease.
    ...(deps.selectScript && deps.runScript
      ? {
          planScript: (
            source: string,
            offsets: Parameters<NonNullable<SqlRun['planScript']>>[1],
            options: Parameters<NonNullable<SqlRun['planScript']>>[2]
          ) => planPostgresqlScript(deps.selectScript!, source, offsets, options),
          runScript: deps.runScript
        }
      : {}),
    ...(deps.receiptOf
      ? { receiptOf: (operationId: string) => deps.receiptOf?.(operationId) ?? null }
      : {}),
    ...(deps.session ? { session: deps.session } : {})
  };
}

/**
 * Browse's SELECT, with no wait on the server: the stored description's SELECT of the readable
 * columns in key order, or, with no stored description, every column of the relation
 * (`SELECT * FROM schema.name`). A describe in the background stores the relation's description
 * again for the details and the next Browse.
 * A kind that is no relation, and a stored description with no readable column, refuse.
 */
function browseOf(catalog: PostgresqlAdapterCatalog): NonNullable<SqlProviderAdapter['browse']> {
  const describeInBackground = createBackgroundDescribe();
  return async (connectionId, locator): Promise<SqlRequest> => {
    if (locator.providerId !== POSTGRESQL_PROVIDER_ID) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'The locator is not PostgreSQL' });
    }
    if (!(RELATION_KINDS as readonly string[]).includes(locator.kind)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only a relation can be browsed' });
    }
    const stored = (await catalog.storedBrowse?.(connectionId, locator)) ?? null;
    describeInBackground(
      `${connectionId}\u0000${JSON.stringify(locator)}`,
      stored?.describedAt ?? null,
      () => catalog.describe(connectionId, locator)
    );
    // A stored "unavailable" part opens `SELECT *` too: the run gives the server's own reason,
    // which a GRANT since the describe may have changed.
    const text =
      stored?.browse.state === 'available'
        ? stored.browse.sql
        : `SELECT * FROM ${quoteIdentifier(locator.schema)}.${quoteIdentifier(locator.name)}`;
    return {
      version: 1,
      providerId: POSTGRESQL_PROVIDER_ID,
      kind: 'sql',
      database: locator.database,
      schema: locator.schema,
      text,
      parameters: []
    };
  };
}

/**
 * A tree action's statement and target from a PostgreSQL locator. A rename's new name is
 * in the text, so the review token, which binds the text, renames to that name only.
 */
export function postgresqlActionTarget(
  action: SqlTreeActionId,
  locator: unknown,
  newName?: string
): SqlTreeActionTarget {
  const parsed = postgresqlLocatorSchema.safeParse(locator);
  if (!parsed.success) throw new SqlTreeActionRefusal('The target is not a PostgreSQL object.');
  const target = parsed.data;
  const text = postgresqlActionStatement(action, target, newName);
  const schema = target.kind === 'database' ? null : target.schema;
  return {
    text,
    database: target.database,
    // A schema's drop or rename runs with no search path schema; a relation's names its schema.
    schema: target.kind === 'schema' ? null : schema,
    subject: `${action}:${locatorKey(target)}`,
    kind: target.kind,
    shownName: 'name' in target ? `${schema}.${target.name}` : (schema ?? target.database)
  };
}

export function postgresqlSqlAdapter(parts: PostgresqlAdapterParts): SqlProviderAdapter {
  return {
    providerId: POSTGRESQL_PROVIDER_ID,
    displayName: POSTGRESQL_DISPLAY_NAME,
    requestSchema: postgresqlRequestSchema,
    // What a statement reaches past its database, for MCP's database allowlist.
    namedTargets: (text, plan) =>
      postgresqlNamedTargets(text, plan ? pg(plan).picked.statement.stmt : undefined),
    // A read of every session's query, which an allowlist of some databases refuses.
    serverWideRead: (text, _database, plan) =>
      postgresqlServerWideRead(text, plan ? pg(plan).picked.statement.stmt : undefined),
    // The tree's Drop, Clear All Rows and Rename: pure, so present with no run
    // or catalog.
    actions: { target: postgresqlActionTarget },
    ...(parts.run ? { run: postgresqlSqlRun(parts.run) } : {}),
    ...(parts.analysis ? { analysis: parts.analysis } : {}),
    // The Explain menu turns off an option the server's version does not have.
    ...(parts.serverVersions
      ? {
          explainSupport: async (
            input: { connectionId: string; database: string },
            signal?: AbortSignal
          ) => ({
            serverVersion: await (parts.serverVersions as Pick<PostgresqlServerVersions, 'of'>).of(
              input.connectionId,
              input.database,
              signal
            )
          })
        }
      : {}),
    ...(parts.parameterTypes
      ? {
          describeParameters: (
            input: Parameters<PostgresqlParameterTypes['describe']>[0],
            signal?: AbortSignal
          ) =>
            (parts.parameterTypes as Pick<PostgresqlParameterTypes, 'describe'>).describe(
              input,
              signal
            )
        }
      : {}),
    ...(parts.catalog
      ? {
          browse: browseOf(parts.catalog),
          relations: {
            relationOf: (...args) =>
              (parts.catalog as PostgresqlAdapterCatalog).relationOf(...args),
            resultSources: (...args) =>
              (parts.catalog as PostgresqlAdapterCatalog).resultSources(...args),
            ...(parts.catalog.readMoreThanOnce
              ? {
                  readMoreThanOnce: (
                    ...args: Parameters<NonNullable<PostgresqlAdapterCatalog['readMoreThanOnce']>>
                  ) =>
                    (
                      parts.catalog as Required<Pick<PostgresqlAdapterCatalog, 'readMoreThanOnce'>>
                    ).readMoreThanOnce(...args)
                }
              : {})
          }
        }
      : {})
  };
}

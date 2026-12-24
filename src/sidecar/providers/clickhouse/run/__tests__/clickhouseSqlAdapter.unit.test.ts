import { describe, expect, it } from 'bun:test';
import type { ClickhouseObjectDescription } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { BrowseLocator } from '@shared/providers/providerTab';
import type { ClickhouseRunInput } from '@sidecar/providers/clickhouse/run/clickhouseExecutor';
import { clickhouseSqlAdapter } from '@sidecar/providers/clickhouse/run/clickhouseSqlAdapter';
import { planClickhouseRun } from '@sidecar/providers/clickhouse/statements/clickhouseStatements';
import { postgresqlSqlAdapter } from '@sidecar/providers/postgresql/contract/postgresqlSqlAdapter';
import { StatementNotSupportedError } from '@sidecar/providers/providerUnavailable';
import { noRun } from '@sidecar/query/providerTabs/providerTabsShared';
import { relationLocatorSchema } from '@sidecar/workspace/tabs/providerTabData';
import { rejection } from '@tests/helpers/rejection';

/**
 * ClickHouse's entry in the SQL provider table: Browse's request from one describe, a locator of
 * another engine refused by each engine's Browse, the run's plan, policy and client deadline, and
 * a stored Browse source of either engine.
 */

const TABLE = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: 'events',
  name: 'hits'
} as const;
const PG_TABLE = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'sales',
  name: 'orders'
} as const;

const catalog = {
  describe: async () =>
    ({ browse: { sql: 'SELECT * FROM `events`.`hits` LIMIT 100' } }) as ClickhouseObjectDescription
};

describe("ClickHouse's SQL adapter", () => {
  it("Browse's request is the describe's SELECT, on the object's database, with no schema", async () => {
    const adapter = clickhouseSqlAdapter({ catalog });
    const request = await adapter.browse?.('ch1', TABLE);
    expect(request).toEqual({
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: 'events',
      schema: null,
      text: 'SELECT * FROM `events`.`hits` LIMIT 100',
      parameters: []
    });
    expect(adapter.requestSchema.safeParse(request).success).toBe(true);
  });

  it("each engine's Browse refuses the other engine's locator", async () => {
    const clickhouse = clickhouseSqlAdapter({ catalog });
    const refused = await rejection(
      clickhouse.browse?.('ch1', PG_TABLE as BrowseLocator) ?? Promise.resolve()
    );
    expect(refused.message).toBe('The locator is not ClickHouse');
    const postgresql = postgresqlSqlAdapter({
      catalog: {
        describe: async () => {
          throw new Error('not read');
        },
        relationOf: async () => null,
        resultSources: async () => []
      }
    });
    const other = await rejection(
      postgresql.browse?.('pg1', TABLE as BrowseLocator) ?? Promise.resolve()
    );
    expect(other.message).toBe('The locator is not PostgreSQL');
  });

  it('has no run without its run parts: a Run says this build has none', () => {
    const adapter = clickhouseSqlAdapter({});
    expect(adapter.run).toBeUndefined();
    expect(adapter.browse).toBeUndefined();
    expect(() => noRun(adapter)).toThrow('This build has no ClickHouse');
  });

  it("runs a read with the plan's class and the client deadline 2 s after the limit", async () => {
    const runs: ClickhouseRunInput[] = [];
    const adapter = clickhouseSqlAdapter({
      run: {
        profile: async () => {
          throw new Error('not read');
        },
        run: async (input) => {
          runs.push(input);
          return { state: 'completed', status: 'success' } as never;
        }
      }
    });
    const run = adapter.run!;
    const offsets = { selectionStart: 0, selectionEnd: 0, cursorOffset: 0 };
    const plan = await run.plan('SHOW TABLES', offsets, {
      explain: false,
      parameters: [],
      writes: true
    });
    expect(plan).toMatchObject({
      text: 'SHOW TABLES',
      facts: { statementClass: 'read', command: 'SHOW' }
    });
    expect(run.policyOf(plan, 'mcp', 4, false)).toEqual({
      statementClass: 'read',
      command: 'SHOW',
      logOrigin: 'mcp',
      destructive: false,
      reviewed: false,
      requestRevision: 4,
      // The part of the text that runs, for the lookups.
      statement: { sourceStartUtf16: 0, sourceEndUtf16: 11 }
    });
    expect(run.reasons(plan)).toEqual([]);
    // A write is planned when the route takes writes, and refused when it does not.
    const write = await run.plan('DROP TABLE t', offsets, {
      explain: false,
      parameters: [],
      writes: true
    });
    expect(write.facts).toEqual({
      statementClass: 'ddl',
      command: 'DROP TABLE',
      destructive: true
    });
    const refused = await rejection(
      run.plan('DROP TABLE t', offsets, { explain: false, parameters: [], writes: false })
    );
    expect((refused as StatementNotSupportedError).reason).toBe('write-not-available');
    // A planned write's reasons carry their labels for the confirm.
    const dropPlan = planClickhouseRun('DROP TABLE t', offsets, {
      explain: false,
      parameters: [],
      writes: true
    });
    expect(run.reasons(dropPlan)).toEqual([{ code: 'drop', label: 'DROP' }]);
    // An Explain's policy names its statement, whose estimate the read adds.
    const explain = await run.plan('SELECT 1', offsets, {
      explain: true,
      parameters: [],
      writes: true
    });
    expect(run.policyOf(explain, 'user')).toMatchObject({
      command: 'EXPLAIN',
      estimate: 'SELECT 1'
    });
    // Its result is the plan, so it names no statement for the lookups.
    expect(run.policyOf(explain, 'user')).not.toHaveProperty('statement');
    // The plan refuses a statement that does not run before any request, also with writes.
    expect(
      await rejection(
        run.plan('ALTER TABLE t FREEZE', offsets, { explain: false, parameters: [], writes: true })
      )
    ).toBeInstanceOf(StatementNotSupportedError);
    await run.run({ executionOptions: { resultLimit: 10, timeoutMs: 30_000 } } as never);
    expect(runs[0]!.executionOptions).toEqual({ resultLimit: 10, timeoutMs: 32_000 });
  });

  it('needs a review for a plan unless the caller says it was reviewed', async () => {
    const run = clickhouseSqlAdapter({
      run: { profile: async () => ({}) as never, run: async () => ({}) as never }
    }).run!;
    const offsets = { selectionStart: 0, selectionEnd: 0, cursorOffset: 0 };
    const plan = await run.plan('SELECT 1', offsets, {
      explain: false,
      parameters: [],
      writes: true
    });
    expect(run.policyOf(plan, 'user', 1)).toMatchObject({ reviewed: false });
    expect(run.policyOf(plan, 'user', 1, true)).toMatchObject({ reviewed: true });
  });

  it('a stored Browse source is a PostgreSQL relation or a ClickHouse object', () => {
    expect(relationLocatorSchema.safeParse(TABLE).success).toBe(true);
    expect(relationLocatorSchema.safeParse(PG_TABLE).success).toBe(true);
    expect(
      relationLocatorSchema.safeParse({
        version: 1,
        providerId: 'clickhouse',
        kind: 'database',
        database: 'events'
      }).success
    ).toBe(false);
    expect(relationLocatorSchema.safeParse({ ...PG_TABLE, kind: 'sequence' }).success).toBe(false);
  });
});

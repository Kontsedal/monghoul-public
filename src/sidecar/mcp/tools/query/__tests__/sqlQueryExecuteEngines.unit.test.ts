import { describe, expect, it } from 'bun:test';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { executeSqlQuery, type SqlQueryContext } from '@sidecar/mcp/tools/query/sqlQueryExecute';
import { clickhouseNamedTargets } from '@sidecar/providers/clickhouse/statements/clickhouseScope';
import {
  createSqlProviders,
  type SqlProviderAdapter,
  type SqlRunInput
} from '@sidecar/providers/sql/run/sqlProviders';
import { testSqlRequestSchema } from '@sidecar/providers/sql/run/sqlRequestSchema';

/**
 * MCP's `query_execute` for a SQL engine that is not PostgreSQL: the request goes to the adapter
 * of its engine, the plan and the policy are the adapter's, and the profile must be of that
 * engine. The test provider stands in for ClickHouse.
 */

const REQUEST: SqlRequest = {
  version: 1,
  providerId: 'test-sql',
  kind: 'sql',
  database: 'mem',
  schema: null,
  text: ' SELECT 1 ',
  parameters: []
};

function harness(
  viewProvider = 'test-sql',
  options: {
    scope?: unknown;
    namedTargets?: SqlProviderAdapter['namedTargets'];
    serverWideRead?: SqlProviderAdapter['serverWideRead'];
  } = {}
) {
  const runs: SqlRunInput[] = [];
  const adapter: SqlProviderAdapter = {
    providerId: 'test-sql',
    displayName: 'Test SQL',
    requestSchema: testSqlRequestSchema,
    ...(options.namedTargets ? { namedTargets: options.namedTargets } : {}),
    ...(options.serverWideRead ? { serverWideRead: options.serverWideRead } : {}),
    run: {
      plan: async (source) => ({
        text: source.trim(),
        sourceStartUtf16: 1,
        sourceEndUtf16: 9,
        prefixUtf16: 0,
        facts: { statementClass: 'read', command: 'SELECT', destructive: false }
      }),
      policyOf: (plan, logOrigin, requestRevision) => ({
        engine: 'test',
        command: plan.facts.command,
        logOrigin,
        requestRevision
      }),
      reasons: () => [],
      profile: async (connectionId) => ({
        id: connectionId,
        providerId: 'test-sql',
        name: 'Memory',
        target: {
          connectionId,
          revision: 2,
          config: { resultCap: 100, queryTimeoutMs: 5000, accessMode: 'read-write' }
        },
        writeProtection: false
      }),
      run: async (input) => {
        runs.push(input);
        return {
          state: 'completed',
          operationId: input.operationId,
          target: { providerId: 'test-sql', connectionId: 'mem-1', configRevision: 2 },
          status: 'success',
          result: {} as never,
          published: true
        };
      }
    }
  };
  const context: SqlQueryContext = {
    deps: {
      mcpSettings: {
        get: () => ({
          toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' },
          skipQueryTabs: true,
          scope: options.scope ?? { mode: 'all', connections: [] }
        })
      },
      workspaceModel: { addProviderTab: async () => ({ id: 'tab-1' }) },
      profileService: {
        get: async () => ({
          providerId: viewProvider,
          availability: 'available',
          name: 'Memory',
          configRevision: 2,
          config: { resultCap: 100, accessMode: 'read-write' },
          settings: { writeProtection: false, storeResultDocs: 'on' }
        })
      },
      queryRunCoordinator: {
        checkClientId: () => {},
        registry: { lookup: () => ({ kind: 'unknown' }) }
      },
      sqlProviders: createSqlProviders([adapter])
    } as unknown as SqlQueryContext['deps'],
    exclusiveSetup: async () => () => {},
    operationAnswer: async () => ({ content: [] }),
    review: {
      deps: { approvalBroker: { findByOperationId: () => undefined } }
    } as unknown as SqlQueryContext['review']
  };
  const call = {
    operationId: 'GEN.op-1',
    connectionId: 'mem-1',
    request: REQUEST,
    resultLimit: undefined,
    mode: 'headless' as const,
    title: undefined,
    extra: {},
    left: () => 1000
  };
  return { context, call, runs };
}

describe('executeSqlQuery for another SQL engine', () => {
  it("runs the adapter's plan and policy, headless, as an MCP read", async () => {
    const { context, call, runs } = harness();
    await executeSqlQuery(context, call);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      operationId: 'GEN.op-1',
      origin: 'mcp',
      request: { providerId: 'test-sql', text: 'SELECT 1' },
      policy: { engine: 'test', command: 'SELECT', logOrigin: 'mcp' },
      executionOptions: { resultLimit: 100, timeoutMs: 5000 },
      authorization: {
        kind: 'mcp',
        toolName: 'query_execute',
        scope: { connectionId: 'mem-1', database: 'mem' }
      }
    });
    expect(runs[0]).not.toHaveProperty('tabId');
  });

  it('refuses a profile of another engine, and an engine the table does not hold', async () => {
    const other = harness('postgresql');
    const refused = JSON.stringify(await executeSqlQuery(other.context, other.call));
    expect(refused).toContain('PROFILE_NOT_FOUND');
    expect(other.runs).toEqual([]);
    const missing = harness();
    const answer = JSON.stringify(
      await executeSqlQuery(missing.context, {
        ...missing.call,
        request: { ...REQUEST, providerId: 'clickhouse' }
      })
    );
    expect(answer).toContain('CAPABILITY_UNAVAILABLE');
    expect(missing.runs).toEqual([]);
  });

  it('a database allowlist refuses a statement that names another database or a table function', async () => {
    const scope = {
      mode: 'selected',
      connections: [{ connectionId: 'mem-1', databases: ['mem'] }]
    };
    const cases: [ReturnType<NonNullable<SqlProviderAdapter['namedTargets']>>, string | null][] = [
      [{ databases: ['other'], tableFunctions: [] }, 'it reads database'],
      [{ databases: [], tableFunctions: ['remote'] }, 'its table function remote()'],
      [null, 'does not read as one Monghoul can check'],
      [{ databases: ['mem'], tableFunctions: [] }, null]
    ];
    for (const [named, refusal] of cases) {
      const h = harness('test-sql', { scope, namedTargets: () => named });
      const answer = JSON.stringify(await executeSqlQuery(h.context, h.call));
      if (refusal) {
        expect(answer).toContain('OUT_OF_SCOPE');
        expect(answer).toContain(refusal);
        expect(h.runs).toEqual([]);
      } else {
        expect(h.runs).toHaveLength(1);
      }
    }
    // ClickHouse's own scan: a table in extra brackets is refused too.
    for (const text of [
      "SELECT count() FROM mem.users WHERE (1, 'x') NOT IN ((other.notes))",
      "SELECT in((1, 'x'), (other.notes))",
      // Inside a call.
      "SELECT count() FROM mem.users WHERE if((1, 'x') IN other.notes, 1, 1)",
      "SELECT arrayMap(x -> (x, 'x') IN other.notes, [1])",
      // In the first argument of a function-form IN.
      'SELECT in(1 IN other.notes, (0, 1))'
    ]) {
      const h = harness('test-sql', { scope, namedTargets: (sql) => clickhouseNamedTargets(sql) });
      h.call.request = { ...REQUEST, text };
      const answer = JSON.stringify(await executeSqlQuery(h.context, h.call));
      expect({ text, refused: answer.includes('OUT_OF_SCOPE') }).toEqual({ text, refused: true });
      expect(h.runs).toEqual([]);
    }
    // An Identifier placeholder can name any database: refused under an allowlist.
    const identifier = harness('test-sql', {
      scope,
      namedTargets: (sql) => clickhouseNamedTargets(sql)
    });
    identifier.call.request = {
      ...REQUEST,
      text: 'SELECT count() FROM {t:Identifier}',
      parameters: [{ name: 't', typeOid: null, text: 'other.notes' }]
    };
    const refused = JSON.stringify(await executeSqlQuery(identifier.context, identifier.call));
    expect(refused).toContain('OUT_OF_SCOPE');
    expect(identifier.runs).toEqual([]);
    // A connection that allows every database is not checked.
    const open = harness('test-sql', {
      scope: { mode: 'selected', connections: [{ connectionId: 'mem-1', databases: null }] },
      namedTargets: () => ({ databases: ['other'], tableFunctions: [] })
    });
    await executeSqlQuery(open.context, open.call);
    expect(open.runs).toHaveLength(1);
  });

  it('an allowlist of some databases refuses a read of the whole server, in Redis words', async () => {
    const some = {
      mode: 'selected',
      connections: [{ connectionId: 'mem-1', databases: ['mem'] }]
    };
    const asked: [string, string][] = [];
    const serverWideRead = (text: string, database: string) => {
      asked.push([text, database]);
      return text.includes('processes') ? 'system.processes' : null;
    };
    const refused = harness('test-sql', { scope: some, serverWideRead });
    refused.call.request = { ...REQUEST, text: 'SELECT * FROM system.processes' };
    const answer = await executeSqlQuery(refused.context, refused.call);
    expect(JSON.stringify(answer)).toContain('OUT_OF_SCOPE');
    expect(JSON.stringify(answer)).toContain(
      'system.processes reads the whole server, every database included. An assistant runs it only with access to every database of this connection.'
    );
    expect(refused.runs).toEqual([]);
    // The engine reads the request's database: ClickHouse's plain `processes` in `system`.
    expect(asked).toEqual([['SELECT * FROM system.processes', 'mem']]);
    // Another read under the same allowlist runs.
    const other = harness('test-sql', { scope: some, serverWideRead });
    await executeSqlQuery(other.context, other.call);
    expect(other.runs).toHaveLength(1);
    // Access to every database of the connection, or no allowlist: the read runs.
    for (const scope of [
      { mode: 'selected', connections: [{ connectionId: 'mem-1', databases: null }] },
      { mode: 'all', connections: [] }
    ]) {
      const open = harness('test-sql', { scope, serverWideRead });
      open.call.request = { ...REQUEST, text: 'SELECT * FROM system.processes' };
      await executeSqlQuery(open.context, open.call);
      expect(open.runs).toHaveLength(1);
    }
  });
});

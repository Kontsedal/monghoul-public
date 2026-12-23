import { describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { defaultMCPToolPolicy } from '@shared/mcp/mcpApprovals';
import { defaultMCPScope } from '@shared/mcp/mcpScope';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { SQLITE_EXPLAIN } from '@shared/providers/sqlite/sqlitePlan';
import { createMCPServer, type MCPDependencies } from '@sidecar/mcp/mcpServer';
import {
  CLICKHOUSE_EXPLAIN_OPTIONS_TEXT,
  explainRequestOf,
  MONGODB_EXPLAIN_TEXT,
  REDIS_EXPLAIN_TEXT,
  SQLITE_EXPLAIN_OPTIONS_TEXT
} from '@sidecar/mcp/tools/query/explainTool';
import { executeSqlQuery, type SqlQueryContext } from '@sidecar/mcp/tools/query/sqlQueryExecute';
import {
  createSqlProviders,
  type SqlProviderAdapter,
  type SqlRunInput
} from '@sidecar/providers/sql/run/sqlProviders';
import { testSqlRequestSchema } from '@sidecar/providers/sql/run/sqlRequestSchema';

/**
 * `query_explain`'s checks: the request each engine's options make, the refusal of MongoDB and
 * Redis with the way that exists, and the SQL path's Explain: an estimate runs with no review, an
 * analyze asks as a read asks, and an Explain the server does not have is refused.
 */

describe('explainRequestOf', () => {
  it("PostgreSQL: the mode's ANALYZE first, the options as the engine's words", () => {
    expect(explainRequestOf('postgresql', 'estimate', [])).toEqual({
      request: { mode: 'estimate', options: [] }
    });
    expect(
      explainRequestOf('postgresql', 'analyze', ['buffers', ' timing  off', 'ANALYZE'])
    ).toEqual({
      request: { mode: 'analyze', options: ['ANALYZE', 'BUFFERS', 'TIMING OFF'] }
    });
    // An unknown word goes to the engine's own check, which refuses it with its text.
    expect(explainRequestOf('postgresql', 'estimate', ['FORMAT XML'])).toEqual({
      request: { mode: 'estimate', options: ['FORMAT XML'] }
    });
  });

  it("ClickHouse: the mode's kind, Plan or Analyze, and nothing else", () => {
    expect(explainRequestOf('clickhouse', 'estimate', [])).toEqual({
      request: { mode: 'estimate', options: ['PLAN'] }
    });
    expect(explainRequestOf('clickhouse', 'analyze', ['analyze'])).toEqual({
      request: { mode: 'analyze', options: ['ANALYZE'] }
    });
    const refused = {
      refused: { code: 'INVALID_REQUEST', message: CLICKHOUSE_EXPLAIN_OPTIONS_TEXT }
    };
    expect(explainRequestOf('clickhouse', 'estimate', ['PIPELINE'])).toEqual(refused);
    expect(explainRequestOf('clickhouse', 'estimate', ['ANALYZE'])).toEqual(refused);
    expect(explainRequestOf('clickhouse', 'analyze', ['PLAN'])).toEqual(refused);
  });

  it('SQLite: one request, whatever the mode, and no option', () => {
    expect(explainRequestOf('sqlite', 'analyze', [])).toEqual({ request: SQLITE_EXPLAIN });
    expect(explainRequestOf('sqlite', 'estimate', ['BUFFERS'])).toEqual({
      refused: { code: 'INVALID_REQUEST', message: SQLITE_EXPLAIN_OPTIONS_TEXT }
    });
  });
});

describe('query_explain refuses an engine with no plan here', () => {
  async function call(providerId: string | undefined, request: Record<string, unknown>) {
    const deps = {
      mcpSettings: {
        get: () => ({
          scope: defaultMCPScope(),
          toolPolicy: defaultMCPToolPolicy(),
          blockedCategories: [],
          blockedTools: []
        })
      },
      mcpActivityModel: { record: async () => null, resolve: async () => null },
      profileService: { providerOf: async () => providerId }
    } as unknown as MCPDependencies;
    const server = createMCPServer(deps);
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const raw = (await client.callTool({
      name: 'query_explain',
      arguments: { operationId: 'GEN.op-1', connectionId: 'c-1', request }
    })) as { content: Array<{ text: string }>; isError?: boolean };
    await client.close();
    return { isError: raw.isError === true, json: JSON.parse(raw.content[0]?.text ?? '{}') };
  }

  const MONGO = {
    version: 1,
    providerId: 'mongodb',
    kind: 'javascript',
    database: 'shop',
    text: 'db.orders.find()'
  };
  const REDIS = { version: 1, providerId: 'redis', kind: 'command', database: '0', text: 'GET k' };

  it('a MongoDB connection, with the explain() way of query_execute', async () => {
    const answer = await call('mongodb', MONGO);
    expect(answer).toEqual({
      isError: true,
      json: {
        apiVersion: 2,
        version: 1,
        state: 'rejected',
        operationId: 'GEN.op-1',
        error: { code: 'CAPABILITY_UNAVAILABLE', message: MONGODB_EXPLAIN_TEXT }
      }
    });
  });

  it('a Redis connection, refused by the provider gate in its words', async () => {
    const answer = await call('redis', REDIS);
    expect(answer.json).toMatchObject({
      version: 1,
      state: 'rejected',
      error: { code: 'CAPABILITY_UNAVAILABLE', message: REDIS_EXPLAIN_TEXT }
    });
  });

  it('a connection that does not exist', async () => {
    const answer = await call(undefined, MONGO);
    expect(answer.json).toMatchObject({
      version: 1,
      state: 'rejected',
      error: { code: 'PROFILE_NOT_FOUND' }
    });
  });
});

describe("the SQL path's Explain", () => {
  const REQUEST: SqlRequest = {
    version: 1,
    providerId: 'test-sql',
    kind: 'sql',
    database: 'mem',
    schema: null,
    text: 'SELECT 1',
    parameters: []
  };

  function harness(options: { ask?: boolean; explainRefusal?: string } = {}) {
    const runs: SqlRunInput[] = [];
    const plans: unknown[] = [];
    const tabs: unknown[] = [];
    const adapter: SqlProviderAdapter = {
      providerId: 'test-sql',
      displayName: 'Test SQL',
      requestSchema: testSqlRequestSchema,
      run: {
        plan: async (source, _offsets, planOptions) => {
          plans.push(planOptions);
          const explain = planOptions.request;
          return {
            text: explain ? `EXPLAIN ${explain.mode} ${source}` : source,
            sourceStartUtf16: 0,
            sourceEndUtf16: source.length,
            prefixUtf16: explain ? 8 + explain.mode.length : 0,
            ...(explain ? { explain } : {}),
            facts: { statementClass: 'read', command: 'EXPLAIN', destructive: false }
          };
        },
        policyOf: (plan) => ({ explain: plan.explain }),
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
        },
        ...(options.explainRefusal === undefined
          ? {}
          : { explainRefusal: async () => options.explainRefusal ?? null })
      }
    };
    const context: SqlQueryContext = {
      deps: {
        mcpSettings: {
          get: () => ({
            toolPolicy: {
              workspace: 'allow',
              appDelete: 'allow',
              database: options.ask ? 'ask' : 'allow'
            },
            skipQueryTabs: true,
            scope: { mode: 'all', connections: [] }
          })
        },
        workspaceModel: {
          addProviderTab: async (tab: unknown) => {
            tabs.push(tab);
            return { id: 'tab-1' };
          }
        },
        profileService: {
          get: async () => ({
            providerId: 'test-sql',
            availability: 'available',
            name: 'Memory',
            configRevision: 2,
            config: { resultCap: 100, accessMode: 'read-write' },
            settings: { writeProtection: true, storeResultDocs: 'on' }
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
      // A full review queue: an Explain that asks is refused there, before any tab.
      review: {
        deps: {
          approvalBroker: { findByOperationId: () => undefined, hasCapacity: () => false }
        }
      } as unknown as SqlQueryContext['review']
    };
    const run = (explain: SqlExplainRequest) =>
      executeSqlQuery(context, {
        operationId: 'GEN.op-1',
        connectionId: 'mem-1',
        request: REQUEST,
        resultLimit: undefined,
        mode: 'headless',
        title: undefined,
        extra: undefined,
        left: () => 1000,
        explain
      });
    return { run, runs, plans, tabs };
  }

  const ESTIMATE: SqlExplainRequest = { mode: 'estimate', options: [] };
  const ANALYZE: SqlExplainRequest = { mode: 'analyze', options: ['ANALYZE'] };

  it('plans the Explain the call asked, and runs an estimate with no review under ask', async () => {
    const { run, runs, plans } = harness({ ask: true });
    await run(ESTIMATE);
    expect(plans).toEqual([
      { explain: true, request: ESTIMATE, parameters: [], writes: true, maintenance: 'light' }
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.request.text).toBe('EXPLAIN estimate SELECT 1');
    // The plan is one answer: it is never cut at the rows per fetch.
    expect(runs[0]?.executionOptions.resultLimit).toBe(SQL_RESULT_CAP.max);
    expect(runs[0]?.policy).toMatchObject({ explain: ESTIMATE });
  });

  it('sends an analyze to the review under ask, and runs it under allow', async () => {
    const asked = harness({ ask: true });
    const answer = await asked.run(ANALYZE);
    expect(JSON.parse((answer.content[0] as { text: string }).text)).toMatchObject({
      state: 'rejected',
      error: { code: 'REVIEW_QUEUE_FULL' }
    });
    expect(asked.runs).toHaveLength(0);
    const allowed = harness();
    await allowed.run(ANALYZE);
    expect(allowed.runs).toHaveLength(1);
  });

  it('refuses an Explain the server does not have, before any review or run', async () => {
    const { run, runs } = harness({ ask: true, explainRefusal: 'No EXPLAIN ANALYZE here.' });
    const answer = await run(ANALYZE);
    expect(JSON.parse((answer.content[0] as { text: string }).text)).toMatchObject({
      state: 'rejected',
      error: {
        code: 'STATEMENT_NOT_SUPPORTED',
        reason: 'explain-option',
        message: 'No EXPLAIN ANALYZE here.'
      }
    });
    expect(runs).toHaveLength(0);
  });
});

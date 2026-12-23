import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_OTHER_DATABASE,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * MCP reads of ClickHouse on the fixture: `query_execute` runs one read under `readonly = 2` in a
 * draft the user can watch or with no tab, answers exact text, keeps a retry to one run, refuses a
 * write with ClickHouse's own reason before any request, keeps a database out of scope out (also
 * from `activity_list`), and sends a read to the user's review under an `ask` policy. The cases
 * make no object on the fixture. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-mcp-read-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(server: ChFixtureServer = 'ch268'): Promise<string> {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `ch-mcp-read-${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: CH_SERVERS[server].port,
      database: CH_FIXTURE_DATABASE,
      username: CH_FIXTURE_USERS.reader.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-only'
    },
    secrets: {
      password: { action: 'set', value: CH_FIXTURE_USERS.reader.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
  return (await app.caller.providerProfiles.create({ profile: input })).id;
}

/** The policy that runs a query with no review. */
const NO_REVIEW = {
  toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
} as const;

type Mcp = Awaited<ReturnType<TestApp['connectMCP']>>;

/** `query_execute`'s arguments for a ClickHouse statement. */
async function chArgs(
  mcp: Mcp,
  connectionId: string,
  text: string,
  extra: Record<string, unknown> = {},
  database = CH_FIXTURE_DATABASE
): Promise<Record<string, unknown>> {
  return {
    operationId: await newOperationId(mcp),
    connectionId,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database,
      schema: null,
      text,
      parameters: []
    },
    ...extra
  };
}

const rowsOf = (answer: { json: any }) => answer.json.result.result.payload.rows;

describe.skipIf(!up)('query_execute runs a ClickHouse read', () => {
  for (const server of CH_SERVER_NAMES) {
    it(`${server}: a read in a draft, as exact text under readonly = 2, and a retry`, async () => {
      const connectionId = await profile(server);
      await app.caller.mcp.updateSettings(NO_REVIEW);
      const mcp = await app.connectMCP();
      const args = await chArgs(
        mcp,
        connectionId,
        "SELECT toUInt64('18446744073709551615') AS big, toDecimal64('1.50', 2) AS d, getSetting('readonly') AS ro",
        { presentation: { mode: 'tab', title: 'Big' } }
      );
      const answer = await callTool(mcp, 'query_execute', args);
      expect(answer.isError).toBe(false);
      expect(answer.json).toMatchObject({ state: 'completed', outcome: 'success' });
      expect(answer.json.result).toMatchObject({ providerId: 'clickhouse' });
      expect(rowsOf(answer)).toEqual([['18446744073709551615', '1.50', '2']]);
      const tabId = answer.json.tabId as string;
      const tab = (await app.caller.tab.get({ id: tabId })) as ProviderQueryTab | null;
      expect(tab).toMatchObject({
        type: 'provider-query',
        providerId: 'clickhouse',
        origin: 'mcp',
        title: 'Big'
      });
      // A retry of the ID answers the same draft and opens no second one.
      const again = await callTool(mcp, 'query_execute', args);
      expect(again.json).toMatchObject({ state: 'completed' });
      const drafts = Object.values((await app.caller.workspace.get()).tabs).filter(
        (row) => row.type === 'provider-query'
      );
      expect(drafts).toHaveLength(1);
      const log = app.sqlite
        .query('SELECT origin, provider_id FROM operation_logs WHERE operation_id = ?')
        .get(args['operationId'] as string) as { origin: string; provider_id: string } | null;
      expect(log).toEqual({ origin: 'mcp', provider_id: 'clickhouse' });
    });
  }

  it('a headless read opens no tab, takes the row cap, and another text under the ID conflicts', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const before = Object.keys((await app.caller.workspace.get()).tabs).length;
    const args = await chArgs(mcp, connectionId, 'SELECT number FROM numbers(50)', {
      presentation: { mode: 'headless' },
      limits: { resultLimit: 5 }
    });
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.json).toMatchObject({ state: 'completed', outcome: 'success' });
    expect(answer.json.tabId).toBeUndefined();
    expect(rowsOf(answer)).toEqual([['0'], ['1'], ['2'], ['3'], ['4']]);
    expect(Object.keys((await app.caller.workspace.get()).tabs).length).toBe(before);
    const other = await callTool(mcp, 'query_execute', {
      ...args,
      request: { ...(args['request'] as object), text: 'SELECT 2' }
    });
    expect(other.json).toMatchObject({ state: 'rejected', error: { code: 'REQUEST_CONFLICT' } });
  });

  it('refuses a write on a read-only profile, a refused clause and another engine, before any request', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    for (const text of [
      `INSERT INTO ${CH_FIXTURE_DATABASE}.write_target VALUES (1)`,
      `ALTER TABLE ${CH_FIXTURE_DATABASE}.write_target DELETE WHERE 1`,
      `DROP TABLE ${CH_FIXTURE_DATABASE}.write_target`,
      `TRUNCATE TABLE ${CH_FIXTURE_DATABASE}.write_target`
    ]) {
      const answer = await callTool(mcp, 'query_execute', await chArgs(mcp, connectionId, text));
      expect({ text, json: answer.json }).toMatchObject({
        text,
        json: { state: 'rejected', error: { code: 'WRITE_DISABLED' } }
      });
    }
    const insert = await callTool(
      mcp,
      'query_execute',
      await chArgs(mcp, connectionId, `INSERT INTO ${CH_FIXTURE_DATABASE}.write_target VALUES (1)`)
    );
    // A ClickHouse write runs by PostgreSQL's rules: a read-only profile refuses it before any
    // review or request.
    expect(insert.json.error).toEqual(
      expect.objectContaining({
        code: 'WRITE_DISABLED',
        message:
          'This connection is read-only. Ask the user to change its access mode to run a write.'
      })
    );
    const settings = await callTool(
      mcp,
      'query_execute',
      await chArgs(mcp, connectionId, 'SELECT 1 SETTINGS readonly = 0')
    );
    expect(settings.json).toMatchObject({ state: 'rejected' });
    const two = await callTool(
      mcp,
      'query_execute',
      await chArgs(mcp, connectionId, 'SELECT 1; SELECT 2')
    );
    expect(two.json).toMatchObject({ state: 'rejected' });
    const mismatch = await callTool(mcp, 'query_execute', {
      operationId: await newOperationId(mcp),
      connectionId,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: CH_FIXTURE_DATABASE,
        schema: null,
        text: 'SELECT 1',
        parameters: []
      }
    });
    expect(mismatch.text).toContain('PROVIDER_MISMATCH');
    // Nothing ran: no ClickHouse run of the assistant is in the log.
    const runs = app.sqlite
      .query("SELECT count(*) AS n FROM operation_logs WHERE provider_id = 'clickhouse'")
      .get() as { n: number };
    expect(runs.n).toBe(0);
  });

  it('keeps a database out of scope out of a run and of activity_list', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    let mcp = await app.connectMCP();
    const otherArgs = await chArgs(mcp, connectionId, 'SELECT 1 AS other', {}, CH_OTHER_DATABASE);
    const ran = await callTool(mcp, 'query_execute', otherArgs);
    expect(ran.json).toMatchObject({ state: 'completed' });
    const ownArgs = await chArgs(mcp, connectionId, 'SELECT 1 AS own');
    expect((await callTool(mcp, 'query_execute', ownArgs)).json).toMatchObject({
      state: 'completed'
    });
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: [CH_FIXTURE_DATABASE] }] }
    });
    mcp = await app.connectMCP();
    const refused = await callTool(
      mcp,
      'query_execute',
      await chArgs(mcp, connectionId, 'SELECT 2', {}, CH_OTHER_DATABASE)
    );
    expect(refused.text).toContain('Out of MCP scope');
    const result = await callTool(mcp, 'result_get', { operationId: otherArgs['operationId'] });
    expect(result.text).toContain('Out of MCP scope');
    const activity = await callTool(mcp, 'activity_list', {});
    const ids = (activity.json.rows as Array<{ operationId: string }>).map(
      (row) => row.operationId
    );
    expect(ids).toContain(ownArgs['operationId'] as string);
    expect(ids).not.toContain(otherArgs['operationId'] as string);
  });

  it('a database allowlist refuses a statement that names another database', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({
      ...NO_REVIEW,
      scope: { mode: 'selected', connections: [{ connectionId, databases: [CH_FIXTURE_DATABASE] }] }
    });
    const mcp = await app.connectMCP();
    for (const text of [
      `SELECT * FROM ${CH_OTHER_DATABASE}.notes`,
      `SELECT * FROM events JOIN ${CH_OTHER_DATABASE}.notes USING id`,
      `SELECT * FROM merge('${CH_OTHER_DATABASE}', '.*')`
    ]) {
      const answer = await callTool(mcp, 'query_execute', await chArgs(mcp, connectionId, text));
      expect({ text, json: answer.json }).toMatchObject({
        text,
        json: { state: 'rejected', error: { code: 'OUT_OF_SCOPE' } }
      });
    }
    // A statement of the allowed database runs.
    const own = await callTool(
      mcp,
      'query_execute',
      await chArgs(mcp, connectionId, `SELECT count() FROM ${CH_FIXTURE_DATABASE}.events`)
    );
    expect(own.json).toMatchObject({ state: 'completed' });
    // A call after the operator IN is a plain function: the allowlist lets it run.
    for (const text of ['SELECT 1 IN tuple(1, 2) AS a', 'SELECT 3 IN range(10) AS a']) {
      const call = await callTool(mcp, 'query_execute', await chArgs(mcp, connectionId, text));
      expect({ text, json: call.json }).toMatchObject({
        text,
        json: { state: 'completed', outcome: 'success' }
      });
    }
  });

  it('an allowlist of some databases refuses a read of system.processes', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({
      ...NO_REVIEW,
      scope: {
        mode: 'selected',
        connections: [{ connectionId, databases: [CH_FIXTURE_DATABASE, 'system'] }]
      }
    });
    const mcp = await app.connectMCP();
    // `system` is on the allowlist, so only the read of the whole server refuses these.
    for (const [text, database, name] of [
      ['SELECT query FROM system.processes', CH_FIXTURE_DATABASE, 'system.processes'],
      ['SELECT count() FROM `system`.`processes`', CH_FIXTURE_DATABASE, 'system.processes'],
      ['SELECT query FROM processes', 'system', 'system.processes'],
      ['SHOW PROCESSLIST', CH_FIXTURE_DATABASE, 'SHOW PROCESSLIST'],
      // The query logs.
      ['SELECT query FROM system.query_log', CH_FIXTURE_DATABASE, 'system.query_log'],
      ['SELECT 1 FROM system.query_thread_log', CH_FIXTURE_DATABASE, 'system.query_thread_log'],
      ['SELECT message FROM text_log', 'system', 'system.text_log']
    ] as const) {
      const answer = await callTool(
        mcp,
        'query_execute',
        await chArgs(mcp, connectionId, text, {}, database)
      );
      expect({ text, json: answer.json }).toMatchObject({
        text,
        json: {
          state: 'rejected',
          error: {
            code: 'OUT_OF_SCOPE',
            message: `${name} reads the whole server, every database included. An assistant runs it only with access to every database of this connection.`
          }
        }
      });
    }
    // Another system table of an allowed database runs.
    const tables = await callTool(
      mcp,
      'query_execute',
      await chArgs(mcp, connectionId, 'SELECT count() FROM system.one')
    );
    expect(tables.json).toMatchObject({ state: 'completed', outcome: 'success' });
    // With every database of the connection, the read runs.
    await app.caller.mcp.updateSettings({
      ...NO_REVIEW,
      scope: { mode: 'selected', connections: [{ connectionId, databases: null }] }
    });
    const open = await callTool(
      mcp,
      'query_execute',
      await chArgs(mcp, connectionId, 'SELECT count() AS n FROM system.processes')
    );
    expect(open.json).toMatchObject({ state: 'completed', outcome: 'success' });
  });

  it('the AI Access trail keeps no credential of a ClickHouse statement', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({ ...NO_REVIEW, activityArgsMode: 'full' });
    const mcp = await app.connectMCP();
    await callTool(
      mcp,
      'query_execute',
      await chArgs(
        mcp,
        connectionId,
        "SELECT * FROM url('http://ann:TRAILSECRET@127.0.0.1:1/x', CSV)"
      )
    );
    const rows = app.sqlite
      .query("SELECT args_summary, args_full FROM mcp_activity WHERE tool_name = 'query_execute'")
      .all() as { args_summary: string | null; args_full: string | null }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain('TRAILSECRET');
    expect(JSON.stringify(rows)).toContain('url(');
  });

  it('an assistant reads bytes that are not UTF-8 as a bytes cell, apart from the text', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const args = await chArgs(mcp, connectionId, "SELECT unhex('ff41') AS b, 'a\\\\xff' AS t", {
      presentation: { mode: 'headless' }
    });
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.json).toMatchObject({ state: 'completed', outcome: 'success' });
    expect(rowsOf(answer)).toEqual([[{ kind: 'bytes', hex: 'ff41', originalBytes: 2 }, 'a\\xff']]);
  });

  it('a user with readonly = 1 reads over MCP too', async () => {
    const { id: connectionId } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-mcp-ro-${Math.random().toString(36).slice(2, 6)}`,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host,
          port: CH_SERVERS.ch268.port,
          database: CH_FIXTURE_DATABASE,
          username: CH_FIXTURE_USERS.readonly.user,
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-only'
        },
        secrets: {
          password: { action: 'set', value: CH_FIXTURE_USERS.readonly.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    });
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const answer = await callTool(
      mcp,
      'query_execute',
      await chArgs(mcp, connectionId, "SELECT getSetting('readonly') AS ro")
    );
    expect(answer.json).toMatchObject({ state: 'completed', outcome: 'success' });
    expect(rowsOf(answer)).toEqual([['1']]);
  });

  it("an ask policy sends a read to the user's review, and the approval runs it once", async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
    });
    const mcp = await app.connectMCP();
    const args = await chArgs(mcp, connectionId, 'SELECT 41 + 1 AS answer', { waitMs: 0 });
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.json).toMatchObject({ state: 'review-required' });
    const tabId = answer.json.tabId as string;
    const approvalId = answer.json.approvalId as string;
    const tab = (await app.caller.tab.get({ id: tabId })) as ProviderQueryTab;
    expect(tab).toMatchObject({ providerId: 'clickhouse', request: { schema: null } });
    const broker = app.runtime.approvalBroker;
    const approval = broker.get(approvalId);
    const digest = await sqlReviewDigest({
      connectionId,
      configRevision: approval?.configRevision ?? 1,
      database: tab.request.database,
      schema: tab.request.schema,
      text: tab.request.text,
      resultLimit: tab.resultLimit
    });
    await app.caller.providerApprovals.approveAndExecute({
      tabId,
      approvalId,
      operationId: approval?.operationId ?? '',
      expectedDigest: digest,
      overrideWriteProtection: false,
      expectedRequestRevision: tab.requestRevision
    });
    for (let i = 0; i < 500 && broker.get(approvalId)?.status === 'executing'; i++) {
      await Bun.sleep(10);
    }
    const settled = await callTool(mcp, 'result_get', { operationId: args['operationId'] });
    expect(settled.isError).toBe(false);
    expect(JSON.stringify(settled.json)).toContain('"42"');
    const runs = app.sqlite
      .query('SELECT count(*) AS n FROM operation_logs WHERE operation_id = ?')
      .get(args['operationId'] as string) as { n: number };
    expect(runs.n).toBe(1);
  });

  it('an approval checks the allowlist again: an edit with an Identifier value is refused', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' },
      scope: { mode: 'selected', connections: [{ connectionId, databases: [CH_FIXTURE_DATABASE] }] }
    });
    const mcp = await app.connectMCP();
    const args = await chArgs(mcp, connectionId, 'SELECT count() FROM events', { waitMs: 0 });
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.json).toMatchObject({ state: 'review-required' });
    const tabId = answer.json.tabId as string;
    const approvalId = answer.json.approvalId as string;
    const tab = (await app.caller.tab.get({ id: tabId })) as ProviderQueryTab;
    // The user edits the draft so a value names another database.
    const request = {
      ...tab.request,
      text: 'SELECT * FROM {db:Identifier}.notes',
      parameters: [{ name: 'db', typeOid: null, text: CH_OTHER_DATABASE }]
    };
    const saved = await app.caller.providerTabs.updateRequest({
      tabId,
      expectedRequestRevision: tab.requestRevision,
      request
    });
    expect(saved).toMatchObject({ status: 'saved' });
    const broker = app.runtime.approvalBroker;
    const approval = broker.get(approvalId);
    const digest = await sqlReviewDigest({
      connectionId,
      configRevision: approval?.configRevision ?? 1,
      database: request.database,
      schema: request.schema,
      text: request.text,
      resultLimit: tab.resultLimit,
      parameters: request.parameters
    });
    const refused = await app.caller.providerApprovals
      .approveAndExecute({
        tabId,
        approvalId,
        operationId: approval?.operationId ?? '',
        expectedDigest: digest,
        overrideWriteProtection: false,
        expectedRequestRevision: saved.requestRevision
      })
      .then(
        () => null,
        (error: { code?: string; message?: string }) => error
      );
    expect(refused).toMatchObject({ code: 'FORBIDDEN' });
    expect(refused?.message).toContain('Out of MCP scope');
    // The review waits, and nothing ran.
    expect(broker.get(approvalId)?.status).toBe('pending');
    const runs = app.sqlite
      .query('SELECT count(*) AS n FROM operation_logs WHERE operation_id = ?')
      .get(args['operationId'] as string) as { n: number };
    expect(runs.n).toBe(0);
  });
});

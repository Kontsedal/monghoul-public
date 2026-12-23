import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  CLICKHOUSE_EXPLAIN_PREFIX,
  clickhousePlanNodes,
  readClickhousePlan
} from '@shared/providers/clickhouse/clickhousePlan';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { ClickhouseLease } from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import { sendRequest } from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { probeExplainAnalyze } from '@sidecar/providers/clickhouse/run/clickhouseRunInsights';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chAdmin,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The profile of a draft's last run from `system.query_log` through `providerTabs.runProfile`, on
 * both fixture servers: the run's query ID is its operation ID, the reader user has no grant on
 * the log, and a result a later run replaced is refused. The test writes the log with
 * `SYSTEM FLUSH LOGS` as the admin user, so the read finds the row at its first try; the app never
 * sends it. Explain's new prefix runs on both servers, and the `EXPLAIN ANALYZE` probe tells them
 * apart. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `ch-profile-${RUN}-${++operations}`;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-profile-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(server: ChFixtureServer, user: ChFixtureUser): Promise<string> {
  const login = CH_FIXTURE_USERS[user];
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: `ch-profile-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host,
        port: CH_SERVERS[server].port,
        database: CH_FIXTURE_DATABASE,
        username: login.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: login.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function run(
  connectionId: string,
  text: string,
  explain = false
): Promise<{ tab: ProviderQueryTab; answer: ProviderRunAnswer; operationId: string }> {
  const tab = await app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: CH_FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
  const operationId = nextId();
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId,
    ...(explain ? { explain: true } : {})
  });
  return { tab, answer, operationId };
}

const READ = "SELECT count() FROM events WHERE kind = 'click'";

for (const server of CH_SERVER_NAMES) {
  describe.skipIf(!up)(`the profile of a run on ${server}`, () => {
    it('reads the finished run from the query log by its operation ID', async () => {
      const { tab, answer, operationId } = await run(await profile(server, 'admin'), READ);
      expect((answer.result as SqlResult).status).toBe('success');
      await chAdmin(server, 'SYSTEM FLUSH LOGS');
      const state = await app.caller.providerTabs.runProfile({ tabId: tab.id, operationId });
      if (state.state !== 'found') throw new Error(`no profile: ${JSON.stringify(state)}`);
      const { profile: found } = state;
      expect(found).toMatchObject({ queryId: operationId, outcome: 'finished', resultRows: 1 });
      expect(found.readRows).toBeGreaterThan(0);
      expect(found.memoryUsage).toBeGreaterThan(0);
      expect(found.peakThreadsUsage).toBeGreaterThan(0);
      expect(found.events.SelectedRows).toBe(found.readRows);
      expect(found.events.SelectedMarks).toBeGreaterThan(0);
      expect(found.events.RealTimeMicroseconds).toBeGreaterThan(0);
      expect(Array.isArray(found.usedProjections)).toBe(true);
      expect(found.distributed).toBe(false);
      // The profile's reads send log_queries = 0: the log holds no row of them. The probe for
      // EXPLAIN ANALYZE has its own purpose in the ID, and the server logs it.
      await chAdmin(server, 'SYSTEM FLUSH LOGS');
      const own = await chAdmin(
        server,
        "SELECT count() FROM system.query_log WHERE event_date >= today() - 1 AND startsWith(query_id, 'monghoul-insight-profile-') AND event_time >= now() - INTERVAL 1 MINUTE"
      );
      expect(own).toBe('0');
    });

    it('answers no access for a user with no grant on the log', async () => {
      const { tab, operationId } = await run(await profile(server, 'reader'), READ);
      const state = await app.caller.providerTabs.runProfile({ tabId: tab.id, operationId });
      expect(state.state).toBe('no-access');
    });

    it('refuses a result that a later run replaced', async () => {
      const { tab } = await run(await profile(server, 'reader'), READ);
      const refusal = await rejection(
        app.caller.providerTabs.runProfile({ tabId: tab.id, operationId: 'another-run' })
      );
      expect(refusal).toMatchObject({ code: 'CONFLICT' });
    });

    it('probes EXPLAIN ANALYZE: 26.8 has it and 26.3 does not', async () => {
      const reader = CH_FIXTURE_USERS.reader;
      const lease = {
        endpoint: {
          protocol: 'http',
          dialHost: host,
          port: CH_SERVERS[server].port,
          identityHost: host,
          username: reader.user,
          password: reader.password,
          caPem: null,
          connectTimeoutMs: 5000
        },
        userReadonly: 0,
        settings: {},
        signal: new AbortController().signal,
        lifecycle: new AbortController().signal,
        generation: {},
        release: () => {}
      } satisfies ClickhouseLease;
      expect(await probeExplainAnalyze(sendRequest, lease)).toBe(
        server === 'ch268' ? 'supported' : 'unsupported'
      );
    });

    it("runs Explain's prefix and reads each step's ID and the key's search", async () => {
      const { answer } = await run(
        await profile(server, 'reader'),
        "SELECT * FROM events WHERE kind = 'click' AND user_id = 5",
        true
      );
      expect(answer.statement.prefixUtf16).toBe(CLICKHOUSE_EXPLAIN_PREFIX.length);
      const plan = readClickhousePlan(answer.result as SqlResult);
      if (!plan) throw new Error('no plan');
      const read = clickhousePlanNodes(plan).find((node) => node.nodeType === 'ReadFromMergeTree')!;
      expect(read.nodeId).toStartWith('ReadFromMergeTree_');
      const key = read.indexes.find((index) => index.type === 'PrimaryKey')!;
      expect(key.searchAlgorithm).toBeDefined();
      // The seed's `kind_idx` is `set(16) GRANULARITY 4`; the server names the type only.
      expect(read.indexes.find((index) => index.type === 'Skip')).toMatchObject({
        name: 'kind_idx',
        description: 'set GRANULARITY 4'
      });
    });
  });
}

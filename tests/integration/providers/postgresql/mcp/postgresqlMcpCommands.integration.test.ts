import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { MAINTENANCE_LIGHT_TEXT } from '@shared/providers/postgresql/postgresqlAnalysis';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * An AI assistant's commands outside a transaction block through MCP, on PostgreSQL 15 and 18: a
 * plain VACUUM or VACUUM ANALYZE follows AI Access's rules for any write (it runs at once when
 * writes need no review, it asks when they do or when the profile is protected), runs outside a
 * transaction with its receipt, and has the 60-minute limit. VACUUM FULL and the CONCURRENTLY forms
 * are refused with their reason and run nothing. The admin role makes the schema `ud122_mcp`; the
 * writer owns its table and runs every case.
 */

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;
const SCHEMA = 'ud122_mcp';
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];

async function admin(server: Server, sql: string): Promise<Record<string, unknown>[]> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, `DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-mcp-cmd-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const NO_REVIEW = {
  toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
} as const;
const ASK = { toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' } } as const;

type Mcp = Awaited<ReturnType<TestApp['connectMCP']>>;

async function profile(server: Server, writeProtection = false): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `mcp-cmd-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: writeProtection ? { enabled: true } : null,
      savePassword: true,
      config: {
        version: 1,
        host: '127.0.0.1',
        port: FIXTURE_SERVERS[server].port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function sqlArgs(
  mcp: Mcp,
  connectionId: string,
  text: string,
  extra: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  return {
    operationId: await newOperationId(mcp),
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: SCHEMA,
      text,
      parameters: []
    },
    ...extra
  };
}

/** Approves a review as the card does, and waits for its run to settle it. */
async function approve(held: { approvalId: string; tabId: string }, override = false) {
  const broker = app.runtime.approvalBroker;
  const approval = broker.get(held.approvalId);
  const tab = (await app.caller.tab.get({ id: held.tabId })) as unknown as ProviderQueryTab;
  const digest = await sqlReviewDigest({
    connectionId: tab.connectionId,
    configRevision: approval?.configRevision ?? 1,
    database: tab.request.database,
    schema: tab.request.schema,
    text: tab.request.text,
    resultLimit: tab.resultLimit
  });
  await app.caller.providerApprovals.approveAndExecute({
    tabId: held.tabId,
    approvalId: held.approvalId,
    operationId: approval?.operationId ?? '',
    expectedDigest: digest,
    overrideWriteProtection: override,
    expectedRequestRevision: tab.requestRevision
  });
  for (let i = 0; i < 500 && broker.get(held.approvalId)?.status === 'executing'; i++) {
    await Bun.sleep(10);
  }
  return broker.get(held.approvalId);
}

/** The last vacuum of the table as the server counts it, by the admin role. */
const vacuums = async (server: Server) =>
  (
    (
      await admin(
        server,
        `SELECT vacuum_count::int AS n FROM pg_stat_user_tables WHERE schemaname = '${SCHEMA}' AND relname = 't'`
      )
    )[0] as { n: number } | undefined
  )?.n ?? 0;

describe.skipIf(!up)("an assistant's commands outside a transaction", () => {
  for (const server of SERVERS) {
    describe(server, () => {
      beforeEach(async () => {
        await admin(
          server,
          `
DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
CREATE SCHEMA ${SCHEMA};
GRANT USAGE, CREATE ON SCHEMA ${SCHEMA} TO ${WRITER.user};
CREATE TABLE ${SCHEMA}.t AS SELECT g AS id FROM generate_series(1, 100) g;
ALTER TABLE ${SCHEMA}.t OWNER TO ${WRITER.user};
`
        );
      });

      it('a plain VACUUM and VACUUM ANALYZE run at once when writes need no review, with their receipt', async () => {
        const connectionId = await profile(server);
        await app.caller.mcp.updateSettings(NO_REVIEW);
        const mcp = await app.connectMCP();
        for (const text of ['VACUUM t', 'VACUUM ANALYZE t']) {
          const args = await sqlArgs(mcp, connectionId, text, {
            presentation: { mode: 'headless' }
          });
          const answer = await callTool(mcp, 'query_execute', args);
          expect({ text, json: answer.json }).toMatchObject({
            text,
            json: {
              state: 'completed',
              outcome: 'success',
              result: {
                result: { writeOutcome: 'committed', command: 'VACUUM', noTransaction: true }
              }
            }
          });
          expect(app.runtime.writeReceipts.get(args['operationId'] as string)).toMatchObject({
            phase: 'committed',
            requesterId: 'mcp',
            origin: 'mcp'
          });
        }
        expect(await vacuums(server)).toBeGreaterThanOrEqual(1);
      });

      it('with writes under review, and on a protected profile, a VACUUM asks first and runs once on approval', async () => {
        const connectionId = await profile(server);
        await app.caller.mcp.updateSettings(ASK);
        const mcp = await app.connectMCP();
        const before = await vacuums(server);
        const asked = await callTool(
          mcp,
          'query_execute',
          await sqlArgs(mcp, connectionId, 'VACUUM t', { waitMs: 0 })
        );
        expect(asked.json).toMatchObject({ state: 'review-required' });
        expect(await vacuums(server)).toBe(before);
        const held = { approvalId: asked.json.approvalId, tabId: asked.json.tabId };
        expect((await approve(held))?.status).toBe('completed');
        expect(await vacuums(server)).toBe(before + 1);
        // A protected profile asks even when writes need no review, and needs the override.
        const guarded = await profile(server, true);
        await app.caller.mcp.updateSettings(NO_REVIEW);
        const protectedAsk = await callTool(
          mcp,
          'query_execute',
          await sqlArgs(mcp, guarded, 'VACUUM t', { waitMs: 0 })
        );
        expect(protectedAsk.json).toMatchObject({ state: 'review-required' });
        expect(
          app.runtime.approvalBroker.get(protectedAsk.json.approvalId)?.writeProtection
        ).toMatchObject({ target: FIXTURE_DATABASE });
        const overridden = await approve(
          { approvalId: protectedAsk.json.approvalId, tabId: protectedAsk.json.tabId },
          true
        );
        expect(overridden?.status).toBe('completed');
        expect(await vacuums(server)).toBe(before + 2);
      });

      it('VACUUM FULL, FREEZE and the other options, and the CONCURRENTLY forms are refused with their reason and run nothing', async () => {
        const connectionId = await profile(server);
        await app.caller.mcp.updateSettings(NO_REVIEW);
        const mcp = await app.connectMCP();
        for (const text of [
          'VACUUM FULL t',
          // Only a plain VACUUM or VACUUM ANALYZE.
          'VACUUM FREEZE t',
          'VACUUM (DISABLE_PAGE_SKIPPING true) t',
          'CREATE INDEX CONCURRENTLY t_c ON t (id)',
          'REINDEX TABLE CONCURRENTLY t',
          `REINDEX SCHEMA ${SCHEMA}`
        ]) {
          const answer = await callTool(
            mcp,
            'query_execute',
            await sqlArgs(mcp, connectionId, text, { presentation: { mode: 'headless' } })
          );
          expect({ text, refused: answer.text.includes(MAINTENANCE_LIGHT_TEXT) }).toEqual({
            text,
            refused: true
          });
        }
        expect(
          await admin(
            server,
            `SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname = '${SCHEMA}'`
          )
        ).toEqual([{ n: 0 }]);
      });
    });
  }
});

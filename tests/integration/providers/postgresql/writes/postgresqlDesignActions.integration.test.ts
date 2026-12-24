import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type {
  ColumnDesign,
  TableDesign
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { ACTION_REVIEW_INVALID_TEXT } from '@sidecar/query/actions/providerActions';
import { DESIGN_READ_ONLY_TEXT } from '@sidecar/query/actions/providerDesignActions';
import { activityRows } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * The table dialogs' writes on PostgreSQL: `prepareDesign` builds and reviews the design's one
 * statement, `executeDesign` runs it once with the token, with no tab. Create Table, Add Column,
 * Create Index CONCURRENTLY (outside a transaction), Vacuum and Analyze run on the fixture; a
 * read-only profile refuses before a token; a token of one design does not run another; a broken
 * fragment is refused with its text. The objects live in the writer's schema `td_design`.
 */

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;
const SERVER = 'pg18' as const;
const SCHEMA = 'td_design';

async function admin<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client(fixtureConfig(SERVER, 'admin'));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

const rowsOf = async (sql: string) => admin(async (client) => (await client.query(sql)).rows);

beforeAll(async () => {
  if (!up) return;
  await admin((client) =>
    client.query(
      `DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${WRITER.user};`
    )
  );
});
afterAll(async () => {
  if (!up) return;
  await admin((client) => client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`));
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-design-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(accessMode: 'read-write' | 'read-only' = 'read-write'): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `design-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS[SERVER].port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

let operations = 0;
const nextId = () => `op-design-${++operations}`;
const target = { providerId: 'postgresql' as const, database: FIXTURE_DATABASE, schema: SCHEMA };

function column(over: Partial<ColumnDesign>): ColumnDesign {
  return {
    name: 'c',
    type: 'text',
    nullable: true,
    defaultExpression: '',
    primaryKey: false,
    unique: false,
    references: null,
    identity: 'none',
    ...over
  };
}

async function act(connectionId: string, design: TableDesign) {
  const review = await app.caller.providerActions.prepareDesign({ connectionId, design });
  const answer = await app.caller.providerActions.executeDesign({
    connectionId,
    design,
    operationId: nextId(),
    writeReviewToken: review.token
  });
  return { review, answer };
}

describe.skipIf(!up)('the table dialogs on PostgreSQL', () => {
  it('Create Table runs the reviewed statement, with a create row from the sidebar', async () => {
    const connectionId = await profile();
    const { review, answer } = await act(connectionId, {
      action: 'create-table',
      target,
      name: 'orders',
      ifNotExists: false,
      columns: [
        column({ name: 'id', type: 'bigint', primaryKey: true, identity: 'always' }),
        column({ name: 'status', nullable: false, defaultExpression: "'new'" }),
        column({ name: 'total', type: 'numeric(12, 2)' })
      ]
    });
    expect(review).toMatchObject({
      command: 'CREATE TABLE',
      statementClass: 'ddl',
      reasons: [],
      writeProtected: false,
      database: FIXTURE_DATABASE,
      schema: SCHEMA
    });
    expect(review.text).toStartWith(`CREATE TABLE "${SCHEMA}"."orders" (`);
    expect(answer.status).toBe('success');
    const columns = await rowsOf(
      `SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = '${SCHEMA}' AND table_name = 'orders' ORDER BY ordinal_position`
    );
    expect(columns.map((row) => row.column_name)).toEqual(['id', 'status', 'total']);
    const rows = await activityRows(app.caller.operationLogs);
    expect(rows.find((row) => row.operationId === answer.operationId)).toMatchObject({
      category: 'administration',
      action: 'create',
      source: 'sidebar'
    });
  }, 60_000);

  it('Add Column, Create Index CONCURRENTLY, Vacuum and Analyze run', async () => {
    const connectionId = await profile();
    const table = { ...target, table: 'orders' };
    expect(
      (
        await act(connectionId, {
          action: 'add-column',
          target: table,
          column: column({ name: 'shipped_at', type: 'timestamptz' })
        })
      ).answer.status
    ).toBe('success');
    const index = await act(connectionId, {
      action: 'create-index',
      target: table,
      name: 'orders_status_idx',
      keys: [{ kind: 'column', value: 'status', direction: 'asc', nulls: null }],
      unique: false,
      where: "status <> 'gone'",
      method: 'btree',
      include: ['total'],
      concurrently: true
    });
    expect(index.review.command).toBe('CREATE INDEX');
    expect(index.answer.status).toBe('success');
    expect(
      await rowsOf(
        `SELECT indexname FROM pg_indexes WHERE schemaname = '${SCHEMA}' AND indexname = 'orders_status_idx'`
      )
    ).toEqual([{ indexname: 'orders_status_idx' }]);
    const rows = await activityRows(app.caller.operationLogs);
    expect(rows.find((row) => row.operationId === index.answer.operationId)?.action).toBe('index');
    for (const design of [
      { action: 'vacuum' as const, target: table, analyze: true },
      { action: 'analyze' as const, target: table }
    ]) {
      const { review, answer } = await act(connectionId, design);
      expect({ command: review.command, status: answer.status }).toEqual({
        command: design.action === 'vacuum' ? 'VACUUM' : 'ANALYZE',
        status: 'success'
      });
    }
  }, 60_000);

  it('a read-only profile refuses before a token exists', async () => {
    const connectionId = await profile('read-only');
    const error = await rejection(
      app.caller.providerActions.prepareDesign({
        connectionId,
        design: { action: 'analyze', target: { ...target, table: 'orders' } }
      })
    );
    expect(error.message).toBe(DESIGN_READ_ONLY_TEXT);
  }, 60_000);

  it('a token of one design does not run another', async () => {
    const connectionId = await profile();
    const table = { ...target, table: 'orders' };
    const review = await app.caller.providerActions.prepareDesign({
      connectionId,
      design: { action: 'analyze', target: table }
    });
    const error = await rejection(
      app.caller.providerActions.executeDesign({
        connectionId,
        design: { action: 'vacuum', target: table },
        operationId: nextId(),
        writeReviewToken: review.token
      })
    );
    expect(error.message).toBe(ACTION_REVIEW_INVALID_TEXT);
  }, 60_000);

  it('refuses a broken fragment and a design of another engine with their texts', async () => {
    const connectionId = await profile();
    const broken = await rejection(
      app.caller.providerActions.prepareDesign({
        connectionId,
        design: {
          action: 'add-column',
          target: { ...target, table: 'orders' },
          column: column({ name: 'x', defaultExpression: '0 -- y' })
        }
      })
    );
    expect(broken.message).toBe('Remove the comment.');
    const other = await rejection(
      app.caller.providerActions.prepareDesign({
        connectionId,
        design: { action: 'analyze', target: { providerId: 'sqlite', table: 'orders' } }
      })
    );
    expect(other.message).toBe('This change is for another kind of database.');
  }, 60_000);
});

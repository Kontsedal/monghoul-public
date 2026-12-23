import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type {
  ColumnDesign,
  TableDesign
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { SERVER_USER_READONLY_TEXT } from '@sidecar/providers/clickhouse/writes/clickhouseWrites';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The table dialogs' writes on ClickHouse: Create Table with an engine and keys, Add Column after a
 * column, a skip index, its build as a mutation that the review names, and Optimize Table with
 * FINAL and DEDUPLICATE. A server user whose readonly setting is set is refused before a review.
 * The suite makes its own database on both servers. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const SERVERS = ['ch263', 'ch268'] as const;
let SERVER: (typeof SERVERS)[number] = 'ch268';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('design');
const DB = suite.name;
const TABLE = `td_${RUN}_events`;
let operations = 0;
const nextId = () => `ch-design-${RUN}-${++operations}`;

async function asAdmin(query: string): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${host}:${CH_SERVERS[SERVER].port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text.trim();
}

beforeAll(async () => {
  if (up) await suite.create();
});
afterAll(async () => {
  if (up) await suite.drop();
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-design-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(login: { user: string; password: string } = CH_FIXTURE_USERS.writer) {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: `ch-design-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host,
        port: CH_SERVERS[SERVER].port,
        database: DB,
        username: login.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: {
        password: { action: 'set', value: login.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

function column(over: Partial<ColumnDesign>): ColumnDesign {
  return {
    name: 'c',
    type: 'String',
    nullable: false,
    defaultExpression: '',
    primaryKey: false,
    unique: false,
    references: null,
    defaultKind: 'DEFAULT',
    codec: '',
    comment: '',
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

const target = { providerId: 'clickhouse' as const, database: DB };
const table = { ...target, table: TABLE };

describe.skipIf(!up)('the table dialogs on ClickHouse', () => {
  it.each(SERVERS)(
    '%s: creates a table, adds a column and a skip index, builds it and optimizes',
    async (server) => {
      SERVER = server;
      // The fixture's writer has no ALTER ADD INDEX grant; the admin has every grant.
      const connectionId = await profile(CH_FIXTURE_USERS.admin);
      const create = await act(connectionId, {
        action: 'create-table',
        target,
        name: TABLE,
        ifNotExists: false,
        columns: [
          column({ name: 'id', type: 'UInt64' }),
          column({ name: 'kind', type: 'LowCardinality(String)', nullable: true }),
          column({ name: 'at', type: 'DateTime', defaultExpression: 'now()' }),
          // COMMENT before CODEC: 26.3 refuses the other order.
          column({ name: 'body', codec: 'ZSTD(3)', comment: 'the body' })
        ],
        engine: 'MergeTree',
        engineParameters: '',
        // A key of two columns with no brackets, as system.tables gives it.
        orderBy: 'id, at',
        partitionBy: 'toYYYYMM(at)',
        primaryKey: '',
        ttl: '',
        settings: '',
        comment: 'design actions'
      });
      expect({ command: create.review.command, answer: create.answer }).toMatchObject({
        command: 'CREATE TABLE',
        answer: { status: 'success' }
      });
      await asAdmin(`INSERT INTO ${DB}.${TABLE} (id, kind) VALUES (1, 'a'), (2, NULL)`);

      const add = await act(connectionId, {
        action: 'add-column',
        target: table,
        column: column({ name: 'note', nullable: true }),
        position: { kind: 'after', column: 'id' }
      });
      expect(add.answer.status).toBe('success');
      expect(
        await asAdmin(
          `SELECT name FROM system.columns WHERE database = '${DB}' AND table = '${TABLE}' ORDER BY position FORMAT CSV`
        )
      ).toBe('"id"\n"note"\n"kind"\n"at"\n"body"');

      const index = await act(connectionId, {
        action: 'create-index',
        target: table,
        name: 'kind_idx',
        keys: [{ kind: 'column', value: 'kind', direction: 'asc', nulls: null }],
        unique: false,
        where: '',
        skipType: 'set',
        skipTypeParameters: '100',
        granularity: 1
      });
      expect({ reasons: index.review.reasons, answer: index.answer }).toMatchObject({
        reasons: [],
        answer: { status: 'success' }
      });

      const build = await act(connectionId, {
        action: 'materialize-index',
        target: table,
        name: 'kind_idx'
      });
      expect(build.review).toMatchObject({
        command: 'ALTER TABLE MATERIALIZE INDEX',
        reasons: ['mutation']
      });
      expect(build.answer.status).toBe('success');

      const optimize = await act(connectionId, {
        action: 'optimize',
        target: table,
        final: true,
        deduplicate: true
      });
      expect(optimize.review).toMatchObject({
        command: 'OPTIMIZE TABLE',
        reasons: ['deduplicate']
      });
      expect(optimize.answer.status).toBe('success');
    },
    120_000
  );

  it('a server user that is read-only is refused before a review', async () => {
    const connectionId = await profile(CH_FIXTURE_USERS.readonly);
    const error = await rejection(
      app.caller.providerActions.prepareDesign({
        connectionId,
        design: { action: 'optimize', target: table }
      })
    );
    expect(error.message).toBe(SERVER_USER_READONLY_TEXT);
  }, 60_000);

  it('a Stop while the server check of the user waits keeps the table from being made (2.2.0)', async () => {
    SERVER = 'ch268';
    const name = `${TABLE}_stopped`;
    await asAdmin(`DROP TABLE IF EXISTS ${DB}.${name}`);
    const connectionId = await profile(CH_FIXTURE_USERS.admin);
    const design: TableDesign = {
      action: 'create-table',
      target,
      name,
      ifNotExists: false,
      columns: [column({ name: 'id', type: 'UInt64' })],
      engine: 'MergeTree',
      engineParameters: '',
      orderBy: 'id',
      partitionBy: '',
      primaryKey: '',
      ttl: '',
      settings: '',
      comment: ''
    };
    const review = await app.caller.providerActions.prepareDesign({ connectionId, design });
    // The check of the user waits, as it does over a slow link or an SSH tunnel.
    const actions = app.runtime.sqlProviders.of('clickhouse')?.actions as {
      designPrecheck: (id: string) => Promise<void>;
    };
    const check = actions.designPrecheck;
    let entered: () => void = () => {};
    const inCheck = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    actions.designPrecheck = async (id) => {
      entered();
      await held;
      return check(id);
    };
    try {
      const operationId = nextId();
      const running = app.caller.providerActions.executeDesign({
        connectionId,
        design,
        operationId,
        writeReviewToken: review.token
      });
      await inCheck;
      expect(await app.caller.providerActions.stopDesign({ operationId })).toEqual({
        stopped: true
      });
      release();
      expect(await running).toEqual({ operationId, status: 'cancelled' });
      expect(await asAdmin(`EXISTS TABLE ${DB}.${name}`)).toBe('0');
      // The route ended: a later Stop finds nothing.
      expect(await app.caller.providerActions.stopDesign({ operationId })).toEqual({
        stopped: false
      });
    } finally {
      actions.designPrecheck = check;
    }
  }, 60_000);
});

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { ACTION_READ_ONLY_TEXT } from '@sidecar/query/actions/providerActions';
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
 * The tree's Drop, Clear All Rows and Rename of a PostgreSQL object on the fixture (plan SD-A to
 * SD-J): `providerActions.prepare` builds and reviews the statement, `execute` runs it once with
 * the token, with no tab; one `administration` row from the sidebar. A read-only profile refuses
 * before any token, a token is bound to its table and lives once, a dependency stops a drop with
 * the server's text, and a name with a quote, a dot and a space drops. The objects belong to the
 * writer role in the schema `ta_actions`, which the admin role makes and drops.
 */

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];
let current: Server = 'pg18';

async function admin<T>(
  run: (client: pg.Client) => Promise<T>,
  server: Server = current
): Promise<T> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

const rowsOf = async (sql: string) => admin(async (client) => (await client.query(sql)).rows);

/** The writer's schema and objects, made again before each case. */
const SETUP = `
DROP SCHEMA IF EXISTS ta_actions CASCADE;
DROP SCHEMA IF EXISTS ta_empty CASCADE;
DROP SCHEMA IF EXISTS "ta actions 2" CASCADE;
DROP SCHEMA IF EXISTS "ta empty 2" CASCADE;
CREATE SCHEMA ta_actions AUTHORIZATION ${WRITER.user};
CREATE SCHEMA ta_empty AUTHORIZATION ${WRITER.user};
SET ROLE ${WRITER.user};
CREATE TABLE ta_actions.items (id integer PRIMARY KEY, v text);
INSERT INTO ta_actions.items SELECT g, 'v' || g FROM generate_series(1, 20) AS g;
CREATE TABLE ta_actions."odd ""name"".x" (id integer);
CREATE VIEW ta_actions.items_view AS SELECT id FROM ta_actions.items;
CREATE VIEW ta_actions.items_view2 AS SELECT id FROM ta_actions.items_view;
CREATE MATERIALIZED VIEW ta_actions.items_mv AS SELECT count(*) AS n FROM ta_actions.items;
RESET ROLE;
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin((client) => client.query(SETUP), server);
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin(
      (client) =>
        client.query(
          'DROP SCHEMA IF EXISTS ta_actions CASCADE; DROP SCHEMA IF EXISTS ta_empty CASCADE; DROP SCHEMA IF EXISTS "ta actions 2" CASCADE; DROP SCHEMA IF EXISTS "ta empty 2" CASCADE'
        ),
      server
    );
  }
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-actions-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(
  server: Server,
  options: {
    accessMode?: PostgresqlConfig['accessMode'];
    writeProtection?: boolean;
    /** The fixture role; a schema's rename needs CREATE on the database, which the writer lacks. */
    role?: 'writer' | 'admin';
  } = {}
): Promise<string> {
  const role = FIXTURE_ROLES[options.role ?? 'writer'];
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `actions-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: options.writeProtection ? { enabled: true } : null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS[server].port,
        database: FIXTURE_DATABASE,
        username: role.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: options.accessMode ?? 'read-write'
      },
      secrets: {
        password: { action: 'set', value: role.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

const object = (kind: string, name: string, schema = 'ta_actions') => ({
  version: 1 as const,
  providerId: 'postgresql' as const,
  kind,
  database: FIXTURE_DATABASE,
  schema,
  name
});
const schemaLocator = (schema: string) => ({
  version: 1 as const,
  providerId: 'postgresql' as const,
  kind: 'schema' as const,
  database: FIXTURE_DATABASE,
  schema
});

let operations = 0;
const nextId = () => `op-actions-${++operations}`;

/** Prepare, then execute with the token: the tree's whole path after a yes. */
async function act(
  connectionId: string,
  action: 'truncate' | 'drop' | 'rename',
  locator: unknown,
  newName?: string
) {
  const target = { connectionId, action, locator, ...(newName === undefined ? {} : { newName }) };
  const review = await app.caller.providerActions.prepare(target);
  const answer = await app.caller.providerActions.execute({
    ...target,
    operationId: nextId(),
    writeReviewToken: review.token
  });
  return { review, answer };
}

/** The names of the relations of `schema`, sorted. */
const relationsOf = async (schema: string) =>
  (
    await rowsOf(
      `SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${schema}' AND relkind IN ('r', 'v', 'm') ORDER BY relname`
    )
  )
    .map((row) => row.relname as string)
    .sort();

describe.skipIf(!up)('the tree actions of PostgreSQL', () => {
  for (const server of SERVERS) {
    it(`${server}: Clear All Rows empties a table, with one administration row from the sidebar`, async () => {
      current = server;
      await admin((client) => client.query(SETUP));
      const connectionId = await profile(server);
      const { review, answer } = await act(connectionId, 'truncate', object('table', 'items'));
      expect(review).toMatchObject({
        text: 'TRUNCATE TABLE "ta_actions"."items"',
        command: 'TRUNCATE TABLE',
        statementClass: 'ddl',
        writeProtected: false,
        database: FIXTURE_DATABASE,
        schema: 'ta_actions'
      });
      expect(answer.status).toBe('success');
      expect(await rowsOf('SELECT count(*)::int AS n FROM ta_actions.items')).toEqual([{ n: 0 }]);
      const rows = await activityRows(app.caller.operationLogs);
      expect(rows.find((row) => row.operationId === answer.operationId)).toMatchObject({
        category: 'administration',
        action: 'other',
        source: 'sidebar'
      });
    }, 60_000);

    it(`${server}: Drop of a table, a view, a materialized view and a schema; a dependency stops one`, async () => {
      current = server;
      await admin((client) => client.query(SETUP));
      const connectionId = await profile(server);
      // A view another view reads stays, with the server's text.
      const blocked = await act(connectionId, 'drop', object('view', 'items_view'));
      expect(blocked.answer.status).toBe('error');
      expect(blocked.answer.message).toContain('depend');
      expect((await act(connectionId, 'drop', object('view', 'items_view2'))).answer.status).toBe(
        'success'
      );
      expect(
        (await act(connectionId, 'drop', object('materialized-view', 'items_mv'))).answer.status
      ).toBe('success');
      expect((await act(connectionId, 'drop', object('table', 'odd "name".x'))).answer.status).toBe(
        'success'
      );
      // A schema that holds objects stays; an empty one drops.
      expect((await act(connectionId, 'drop', schemaLocator('ta_actions'))).answer.status).toBe(
        'error'
      );
      const empty = await act(connectionId, 'drop', schemaLocator('ta_empty'));
      expect(empty.review.text).toBe('DROP SCHEMA IF EXISTS "ta_empty"');
      expect(empty.answer.message ?? empty.answer.status).toBe('success');
      expect(
        await rowsOf(
          "SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'ta_actions' AND relkind IN ('r', 'v', 'm') ORDER BY relname"
        )
      ).toEqual([{ relname: 'items' }, { relname: 'items_view' }]);
      expect(await rowsOf("SELECT 1 FROM pg_namespace WHERE nspname = 'ta_empty'")).toEqual([]);
      const rows = await activityRows(app.caller.operationLogs);
      expect(rows.filter((row) => row.action === 'drop' && row.source === 'sidebar').length).toBe(
        6
      );
    }, 60_000);

    it(`${server}: a read-only profile refuses before any token; a token is bound and lives once`, async () => {
      current = server;
      await admin((client) => client.query(SETUP));
      const readOnly = await profile(server, { accessMode: 'read-only' });
      expect(
        await rejection(
          app.caller.providerActions.prepare({
            connectionId: readOnly,
            action: 'truncate',
            locator: object('table', 'items')
          })
        )
      ).toMatchObject({ code: 'FORBIDDEN', message: ACTION_READ_ONLY_TEXT });

      const connectionId = await profile(server, { writeProtection: true });
      const review = await app.caller.providerActions.prepare({
        connectionId,
        action: 'drop',
        locator: object('table', 'items')
      });
      expect(review.writeProtected).toBe(true);
      // The token of `items` does not drop the view, nor clear `items`.
      const wrong = await rejection(
        app.caller.providerActions.execute({
          connectionId,
          action: 'drop',
          locator: object('view', 'items_view'),
          operationId: nextId(),
          writeReviewToken: review.token
        })
      );
      expect(wrong).toMatchObject({ code: 'BAD_REQUEST' });
      // The refused token is spent.
      expect(
        await rejection(
          app.caller.providerActions.execute({
            connectionId,
            action: 'drop',
            locator: object('table', 'items'),
            operationId: nextId(),
            writeReviewToken: review.token
          })
        )
      ).toMatchObject({ code: 'BAD_REQUEST' });
      // A system schema is refused before any plan.
      expect(
        await rejection(
          app.caller.providerActions.prepare({
            connectionId,
            action: 'drop',
            locator: schemaLocator('pg_catalog')
          })
        )
      ).toMatchObject({ code: 'BAD_REQUEST' });
      expect(await rowsOf('SELECT count(*)::int AS n FROM ta_actions.items')).toEqual([{ n: 20 }]);
    }, 60_000);
  }
});

describe.skipIf(!up)('Rename of a PostgreSQL object', () => {
  for (const server of SERVERS) {
    it(`${server}: a table, a view, a materialized view and two schemas; the views follow`, async () => {
      current = server;
      await admin((client) => client.query(SETUP));
      const connectionId = await profile(server);
      const table = await act(connectionId, 'rename', object('table', 'items'), 'odd "new".name x');
      expect(table.review).toMatchObject({
        text: 'ALTER TABLE "ta_actions"."items" RENAME TO "odd ""new"".name x"',
        command: 'ALTER TABLE',
        statementClass: 'ddl',
        reasons: [],
        writeProtected: false,
        schema: 'ta_actions'
      });
      expect(table.answer.status).toBe('success');
      // The view on the table follows the rename: PostgreSQL keeps the link, not the name.
      expect(await rowsOf('SELECT count(*)::int AS n FROM ta_actions.items_view2')).toEqual([
        { n: 20 }
      ]);
      expect(
        (await act(connectionId, 'rename', object('view', 'items_view2'), 'v2')).answer.status
      ).toBe('success');
      expect(
        (await act(connectionId, 'rename', object('materialized-view', 'items_mv'), 'mv 2')).answer
          .status
      ).toBe('success');
      expect(await relationsOf('ta_actions')).toEqual([
        'items_view',
        'mv 2',
        'odd "name".x',
        'odd "new".name x',
        'v2'
      ]);
      // A schema's rename needs CREATE on the database: the writer gets the server's text.
      const denied = await act(connectionId, 'rename', schemaLocator('ta_empty'), 'ta empty 2');
      expect(denied.answer.status).toBe('error');
      expect(denied.answer.message).toContain('permission denied for database');
      // An empty schema and one that holds objects: the objects move with it.
      const owner = await profile(server, { role: 'admin' });
      const empty = await act(owner, 'rename', schemaLocator('ta_empty'), 'ta empty 2');
      expect(empty.review).toMatchObject({
        text: 'ALTER SCHEMA "ta_empty" RENAME TO "ta empty 2"',
        schema: null
      });
      expect(empty.answer.status).toBe('success');
      expect(
        (await act(owner, 'rename', schemaLocator('ta_actions'), 'ta actions 2')).answer.status
      ).toBe('success');
      expect(await relationsOf('ta actions 2')).toHaveLength(5);
      expect(
        await rowsOf("SELECT 1 FROM pg_namespace WHERE nspname IN ('ta_actions', 'ta_empty')")
      ).toEqual([]);
      // One rename row a write from the sidebar; a relation's names its new name, a schema's not.
      const rows = (await activityRows(app.caller.operationLogs)).filter(
        (row) => row.action === 'rename' && row.source === 'sidebar'
      );
      expect(rows.length).toBe(6);
      expect(rows.find((row) => row.operationId === table.answer.operationId)).toMatchObject({
        category: 'administration',
        renamedTo: { collection: 'odd "new".name x' }
      });
      expect(rows.find((row) => row.operationId === empty.answer.operationId)?.renamedTo).toBe(
        undefined
      );
    }, 60_000);

    it(`${server}: a name that exists stays with the server's text; a token renames to its name only`, async () => {
      current = server;
      await admin((client) => client.query(SETUP));
      const connectionId = await profile(server);
      const taken = await act(connectionId, 'rename', object('table', 'items'), 'items_view');
      expect(taken.answer.status).toBe('error');
      expect(taken.answer.message).toContain('already exists');
      // The token for one new name does not rename to another.
      const review = await app.caller.providerActions.prepare({
        connectionId,
        action: 'rename',
        locator: object('table', 'items'),
        newName: 'a'
      });
      expect(
        await rejection(
          app.caller.providerActions.execute({
            connectionId,
            action: 'rename',
            locator: object('table', 'items'),
            newName: 'b',
            operationId: nextId(),
            writeReviewToken: review.token
          })
        )
      ).toMatchObject({ code: 'BAD_REQUEST' });
      // A bad name and a read-only profile are refused before any token.
      expect(
        await rejection(
          app.caller.providerActions.prepare({
            connectionId,
            action: 'rename',
            locator: schemaLocator('ta_empty'),
            newName: 'pg_mine'
          })
        )
      ).toMatchObject({ code: 'BAD_REQUEST' });
      const readOnly = await profile(server, { accessMode: 'read-only' });
      expect(
        await rejection(
          app.caller.providerActions.prepare({
            connectionId: readOnly,
            action: 'rename',
            locator: object('table', 'items'),
            newName: 'c'
          })
        )
      ).toMatchObject({ code: 'FORBIDDEN', message: ACTION_READ_ONLY_TEXT });
      // A write-protected profile's review says so, so the window asks Rename Anyway.
      const guarded = await profile(server, { writeProtection: true });
      expect(
        (
          await app.caller.providerActions.prepare({
            connectionId: guarded,
            action: 'rename',
            locator: object('table', 'items'),
            newName: 'c'
          })
        ).writeProtected
      ).toBe(true);
      expect(await relationsOf('ta_actions')).toContain('items');
    }, 60_000);

    it(`${server}: a pin of the old name is unavailable and an open draft keeps its text`, async () => {
      current = server;
      await admin((client) => client.query(SETUP));
      const connectionId = await profile(server);
      const pinned = await app.caller.providerCatalog.pin({
        connectionId,
        locator: object('table', 'items')
      });
      const tab = await app.caller.providerTabs.create({
        connectionId,
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: FIXTURE_DATABASE,
          schema: 'ta_actions',
          text: 'SELECT * FROM ta_actions.items',
          parameters: []
        }
      });
      expect(
        (await act(connectionId, 'rename', object('table', 'items'), 'items_old')).answer.status
      ).toBe('success');
      // The listing after the rename shows the new name and not the old one.
      const page = await app.caller.providerCatalog.listChildren({
        connectionId,
        providerId: 'postgresql',
        parent: schemaLocator('ta_actions'),
        pageSize: 200,
        refresh: true,
        showSystem: false,
        kinds: ['table']
      });
      const names = ('items' in page ? page.items : []).map((item) => item.name);
      expect(names).toContain('items_old');
      expect(names).not.toContain('items');
      const pins = (await app.caller.providerCatalog.listPins()).filter(
        (pin) => 'providerId' in pin && pin.providerId === 'postgresql'
      );
      expect(pins.find((pin) => pin.id === pinned.pinId)).toMatchObject({ state: 'unavailable' });
      // The draft keeps its text; its next run gets the server's own error.
      const draft = await app.caller.tab.get({ id: tab.id });
      if (draft?.type !== 'provider-query') throw new Error('expected the draft');
      expect(draft.request.text).toBe('SELECT * FROM ta_actions.items');
      const run = await app.caller.providerTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: nextId()
      });
      expect(run.status).toBe('error');
    }, 60_000);
  }
});

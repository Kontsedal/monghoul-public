import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { rejection } from '@tests/helpers/rejection';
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
 * `providerMutations.editState` over the fixture: a draft's read captures its edit snapshot in the
 * read's transaction, and the route answers its tokens and column facts, or why the result cannot
 * be edited. A rerun, a write to the database and a read-only profile each end the authority.
 */

const up = await postgresFixtureUp();
const SERVERS = ['pg15', 'pg18'] as const;

async function admin(server: (typeof SERVERS)[number], sql: string): Promise<void> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

const SETUP = `
DROP SCHEMA IF EXISTS se_route CASCADE;
CREATE SCHEMA se_route;
CREATE TABLE se_route.items (id integer PRIMARY KEY, label text NOT NULL, note text);
INSERT INTO se_route.items VALUES (1, 'a', NULL), (2, 'b', 'x'), (3, 'c', '');
CREATE TABLE se_route.other (id integer PRIMARY KEY, item_id integer);
GRANT USAGE ON SCHEMA se_route TO monghoul_writer;
GRANT ALL ON ALL TABLES IN SCHEMA se_route TO monghoul_writer;
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, SETUP);
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, 'DROP SCHEMA IF EXISTS se_route CASCADE');
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-edit-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(
  server: (typeof SERVERS)[number],
  accessMode: 'read-only' | 'read-write' = 'read-write'
): Promise<string> {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS[server].port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES.writer.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `edit-${server}-${accessMode}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES.writer.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

let runs = 0;
async function draft(connectionId: string, text: string) {
  const tab = await app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
  return tab;
}

async function run(tab: { id: string; requestRevision: number }) {
  const operationId = `edit-${++runs}-${Math.random().toString(36).slice(2, 6)}`;
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId
  });
  return { answer, operationId };
}

describe.skipIf(!up)('providerMutations.editState', () => {
  for (const server of SERVERS) {
    describe(server, () => {
      it('a read of one table with its key answers a token a row and the column facts', async () => {
        const tab = await draft(await profile(server), 'SELECT * FROM se_route.items ORDER BY id');
        const { answer, operationId } = await run(tab);
        expect(answer.status).toBe('success');
        const state = await app.caller.providerMutations.editState({ tabId: tab.id, operationId });
        if (!state.editable) throw new Error(`refused: ${state.refusal}`);
        expect(state.relation).toEqual({ schema: 'se_route', name: 'items' });
        expect(state.rowTokens).toHaveLength(3);
        expect(state.columns.map((c) => [c.name, c.refusal])).toEqual([
          ['id', 'key'],
          ['label', null],
          ['note', null]
        ]);
        expect(state.insert.fields.map((f) => [f.name, f.required])).toEqual([
          ['id', true],
          ['label', true],
          ['note', false]
        ]);
        // Nothing of a row version reaches the client.
        expect(JSON.stringify(state)).not.toMatch(/xmin|ctid|tableoid/);
        // The store holds no token: the stored result has no edit field.
        const rows = app.sqlite.query('SELECT * FROM tab_results').all();
        expect(rows.length).toBeGreaterThan(0);
        expect(JSON.stringify(rows)).not.toContain(state.rowTokens[0]!);
      });

      it('a join is not editable; a read-only profile says so; a rerun ends the first read', async () => {
        const writer = await profile(server);
        const join = await draft(
          writer,
          'SELECT i.id, o.id AS other FROM se_route.items i JOIN se_route.other o ON o.item_id = i.id'
        );
        const joined = await run(join);
        expect(
          await app.caller.providerMutations.editState({
            tabId: join.id,
            operationId: joined.operationId
          })
        ).toEqual({ editable: false, refusal: 'shape' });

        const reader = await draft(
          await profile(server, 'read-only'),
          'SELECT * FROM se_route.items'
        );
        const read = await run(reader);
        expect(
          await app.caller.providerMutations.editState({
            tabId: reader.id,
            operationId: read.operationId
          })
        ).toEqual({ editable: false, refusal: 'read-only' });

        const tab = await draft(writer, 'SELECT * FROM se_route.items');
        const first = await run(tab);
        const second = await run(tab);
        expect(
          await app.caller.providerMutations.editState({
            tabId: tab.id,
            operationId: first.operationId
          })
        ).toEqual({ editable: false, refusal: 'expired' });
        expect(
          (
            await app.caller.providerMutations.editState({
              tabId: tab.id,
              operationId: second.operationId
            })
          ).editable
        ).toBe(true);
      });

      it('a write to the database ends the snapshots of its reads', async () => {
        const writer = await profile(server);
        const tab = await draft(writer, 'SELECT * FROM se_route.items');
        const read = await run(tab);
        const write = await draft(writer, "UPDATE se_route.items SET note = 'y' WHERE id = 2");
        const wrote = await run(write);
        expect(wrote.answer.status).toBe('success');
        expect(
          await app.caller.providerMutations.editState({
            tabId: tab.id,
            operationId: read.operationId
          })
        ).toEqual({ editable: false, refusal: 'expired' });
      });

      it('an unknown tab is not found', async () => {
        const error = await rejection<{ code: string }>(
          app.caller.providerMutations.editState({ tabId: 'no-tab', operationId: 'x' })
        );
        expect(error.code).toBe('NOT_FOUND');
      });
    });
  }
});

describe.skipIf(!up)('providerMutations.prepare', () => {
  for (const server of SERVERS) {
    describe(server, () => {
      /** A fresh table of its own, so a schema change touches no other case. */
      async function table(name: string) {
        await admin(
          server,
          `DROP TABLE IF EXISTS se_route.${name};
           CREATE TABLE se_route.${name} (id integer PRIMARY KEY, label text NOT NULL, note text);
           INSERT INTO se_route.${name} VALUES (1, 'a', NULL), (2, 'b', 'x');
           GRANT ALL ON se_route.${name} TO monghoul_writer;`
        );
      }
      // The caller keeps the cause; over HTTP the formatter puts its code in `data.appCode`.
      const appCode = (error: unknown) =>
        (error as { cause?: { code?: string } }).cause?.code ?? null;

      it('builds the batch to review, and writes nothing', async () => {
        await table(`p_${server}`);
        const tab = await draft(
          await profile(server),
          `SELECT * FROM se_route.p_${server} ORDER BY id`
        );
        const read = await run(tab);
        const state = await app.caller.providerMutations.editState({
          tabId: tab.id,
          operationId: read.operationId
        });
        if (!state.editable) throw new Error(`refused: ${state.refusal}`);
        const prepared = await app.caller.providerMutations.prepare({
          tabId: tab.id,
          operationId: read.operationId,
          snapshotId: state.snapshotId,
          changes: [
            {
              kind: 'update',
              rowToken: state.rowTokens[1]!,
              values: { c2: { kind: 'value', text: 'changed' } }
            },
            { kind: 'delete', rowToken: state.rowTokens[0]! },
            {
              kind: 'insert',
              draftId: 'd1',
              values: { a1: { kind: 'value', text: '3' }, a2: { kind: 'value', text: 'c' } }
            }
          ]
        });
        expect(prepared.counts).toEqual({ updates: 1, deletes: 1, inserts: 1 });
        expect(prepared.statements.map((s) => s.kind)).toEqual(['delete', 'update', 'insert']);
        expect(prepared.statements[1]!.sql).toStartWith(
          `UPDATE ONLY "se_route"."p_${server}" SET "note" = $1::text`
        );
        expect(prepared.digest).toMatch(/^[0-9a-f]{64}$/);
        expect(prepared.expiresAt).toBeGreaterThan(Date.now());
        // Nothing changed on the server.
        const client = new pg.Client(fixtureConfig(server, 'admin'));
        await client.connect();
        try {
          const rows = (await client.query(`SELECT id, note FROM se_route.p_${server} ORDER BY id`))
            .rows;
          expect(rows).toEqual([
            { id: 1, note: null },
            { id: 2, note: 'x' }
          ]);
        } finally {
          await client.end();
        }
        await app.caller.providerMutations.discard({ tabId: tab.id });
      });

      it('a forged token, a changed table and a replaced result are refused with their codes', async () => {
        await table(`q_${server}`);
        const tab = await draft(await profile(server), `SELECT * FROM se_route.q_${server}`);
        const read = await run(tab);
        const state = await app.caller.providerMutations.editState({
          tabId: tab.id,
          operationId: read.operationId
        });
        if (!state.editable) throw new Error(`refused: ${state.refusal}`);
        const prepare = (
          changes: Parameters<typeof app.caller.providerMutations.prepare>[0]['changes'],
          operationId = read.operationId
        ) =>
          app.caller.providerMutations.prepare({
            tabId: tab.id,
            operationId,
            snapshotId: state.snapshotId,
            changes
          });
        const forged = await rejection(prepare([{ kind: 'delete', rowToken: 'forged-token' }]));
        expect(appCode(forged)).toBe('EDIT_INPUT_INVALID');
        const keyEdit = await rejection(
          prepare([
            {
              kind: 'update',
              rowToken: state.rowTokens[0]!,
              values: { c0: { kind: 'value', text: '9' } }
            }
          ])
        );
        expect(appCode(keyEdit)).toBe('EDIT_INPUT_INVALID');
        await admin(server, `ALTER TABLE se_route.q_${server} ADD COLUMN extra integer`);
        const changed = await rejection(
          prepare([{ kind: 'delete', rowToken: state.rowTokens[0]! }])
        );
        expect(appCode(changed)).toBe('SCHEMA_CHANGED');
        const replaced = await rejection<{ code: string }>(
          prepare([{ kind: 'delete', rowToken: state.rowTokens[0]! }], 'another-run')
        );
        expect(replaced.code).toBe('CONFLICT');
      });

      it('a grant taken away after the read is SCHEMA_CHANGED', async () => {
        await table(`g_${server}`);
        const tab = await draft(await profile(server), `SELECT * FROM se_route.g_${server}`);
        const read = await run(tab);
        const state = await app.caller.providerMutations.editState({
          tabId: tab.id,
          operationId: read.operationId
        });
        if (!state.editable) throw new Error(`refused: ${state.refusal}`);
        await admin(server, `REVOKE UPDATE ON se_route.g_${server} FROM monghoul_writer`);
        const changed = await rejection(
          app.caller.providerMutations.prepare({
            tabId: tab.id,
            operationId: read.operationId,
            snapshotId: state.snapshotId,
            changes: [
              {
                kind: 'update',
                rowToken: state.rowTokens[0]!,
                values: { c2: { kind: 'value', text: 'x' } }
              }
            ]
          })
        );
        expect(appCode(changed)).toBe('SCHEMA_CHANGED');
      });
    });
  }
});

describe.skipIf(!up)('providerMutations', () => {
  for (const server of SERVERS) {
    describe(server, () => {
      const appCode = (error: unknown) =>
        (error as { cause?: { code?: string } }).cause?.code ?? null;
      const value = (text: string) => ({ kind: 'value' as const, text });

      async function query<R>(sql: string): Promise<R[]> {
        const client = new pg.Client(fixtureConfig(server, 'admin'));
        await client.connect();
        try {
          return (await client.query(sql)).rows as R[];
        } finally {
          await client.end();
        }
      }

      /** A fresh table of its own, with `extra` SQL after it. */
      async function table(name: string, extra = '') {
        await admin(
          server,
          `DROP TABLE IF EXISTS se_route.${name};
           CREATE TABLE se_route.${name} (id integer PRIMARY KEY, label text NOT NULL, note text);
           INSERT INTO se_route.${name} VALUES (1, 'a', NULL), (2, 'b', 'x');
           GRANT ALL ON se_route.${name} TO monghoul_writer;
           ${extra}`
        );
      }

      const rowsOf = (name: string) =>
        query<{ id: number; label: string; note: string | null }>(
          `SELECT id, label, note FROM se_route.${name} ORDER BY id`
        );

      /** A read of `sql` in a new tab, and its edit facts. */
      async function readOf(sql: string, connectionId?: string) {
        const tab = await draft(connectionId ?? (await profile(server)), sql);
        const { operationId } = await run(tab);
        const state = await app.caller.providerMutations.editState({ tabId: tab.id, operationId });
        if (!state.editable) throw new Error(`refused: ${state.refusal}`);
        return { tab, operationId, state };
      }

      const laterChanges: [string, (table: string) => string][] = [
        ['a new rewrite rule', (t) => `CREATE RULE noop AS ON DELETE TO ${t} DO INSTEAD NOTHING`],
        ['row level security turned on', (t) => `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`],
        ['a column grant taken away', (t) => `REVOKE UPDATE (note) ON ${t} FROM monghoul_writer`]
      ];
      for (const [i, [label, change]] of laterChanges.entries()) {
        it(`${label} after the read is SCHEMA_CHANGED at prepare, and the table is unchanged`, async () => {
          const name = `later_${i}_${server}`;
          const qualified = `se_route.${name}`;
          // Grants by column, so a column REVOKE changes what the login may update.
          await table(
            name,
            `REVOKE ALL ON ${qualified} FROM monghoul_writer;
             GRANT SELECT, INSERT, DELETE ON ${qualified} TO monghoul_writer;
             GRANT UPDATE (label, note) ON ${qualified} TO monghoul_writer;`
          );
          const read = await readOf(`SELECT * FROM ${qualified} ORDER BY id`);
          await admin(server, change(qualified));
          const changed = await rejection(
            app.caller.providerMutations.prepare({
              tabId: read.tab.id,
              operationId: read.operationId,
              snapshotId: read.state.snapshotId,
              changes: [
                { kind: 'update', rowToken: read.state.rowTokens[0]!, values: { c1: value('n') } }
              ]
            })
          );
          expect(appCode(changed)).toBe('SCHEMA_CHANGED');
          expect(await rowsOf(name)).toEqual([
            { id: 1, label: 'a', note: null },
            { id: 2, label: 'b', note: 'x' }
          ]);
        });
      }

      it('a prepare holds no lock and leaves no transaction open', async () => {
        const name = `nolock_${server}`;
        await table(name);
        const read = await readOf(`SELECT * FROM se_route.${name} ORDER BY id`);
        const prepared = await app.caller.providerMutations.prepare({
          tabId: read.tab.id,
          operationId: read.operationId,
          snapshotId: read.state.snapshotId,
          changes: [
            { kind: 'update', rowToken: read.state.rowTokens[0]!, values: { c2: value('n') } },
            { kind: 'delete', rowToken: read.state.rowTokens[1]! }
          ]
        });
        expect(prepared.counts).toEqual({ updates: 1, deletes: 1, inserts: 0 });
        // While the review is open, another session takes the table and a row with NOWAIT.
        const other = new pg.Client(fixtureConfig(server, 'admin'));
        await other.connect();
        try {
          await other.query('BEGIN');
          await other.query(`LOCK TABLE se_route.${name} IN ACCESS EXCLUSIVE MODE NOWAIT`);
          const locked = await other.query(
            `SELECT id FROM se_route.${name} WHERE id = 1 FOR UPDATE NOWAIT`
          );
          expect(locked.rows).toEqual([{ id: 1 }]);
          await other.query('ROLLBACK');
        } finally {
          await other.end();
        }
        const open = await query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE usename = 'monghoul_writer' AND state LIKE 'idle in transaction%'`
        );
        expect(open).toEqual([{ n: 0 }]);
        expect(await rowsOf(name)).toEqual([
          { id: 1, label: 'a', note: null },
          { id: 2, label: 'b', note: 'x' }
        ]);
      });

      it('a forged update of a generated or an identity column is EDIT_INPUT_INVALID', async () => {
        const name = `forged_${server}`;
        await admin(
          server,
          `DROP TABLE IF EXISTS se_route.${name};
           CREATE TABLE se_route.${name} (id integer PRIMARY KEY, label text,
             seq integer GENERATED ALWAYS AS IDENTITY, twice integer GENERATED ALWAYS AS (id * 2) STORED);
           INSERT INTO se_route.${name} (id, label) VALUES (1, 'a');
           GRANT ALL ON se_route.${name} TO monghoul_writer;`
        );
        const read = await readOf(`SELECT * FROM se_route.${name}`);
        expect(read.state.columns.map((c) => [c.name, c.refusal])).toEqual([
          ['id', 'key'],
          ['label', null],
          ['seq', 'identity'],
          ['twice', 'generated']
        ]);
        for (const column of ['c2', 'c3']) {
          const forged = await rejection(
            app.caller.providerMutations.prepare({
              tabId: read.tab.id,
              operationId: read.operationId,
              snapshotId: read.state.snapshotId,
              changes: [
                {
                  kind: 'update',
                  rowToken: read.state.rowTokens[0]!,
                  values: { [column]: value('7') }
                }
              ]
            })
          );
          expect(appCode(forged), column).toBe('EDIT_INPUT_INVALID');
        }
        // The other cell of the row still takes a change.
        const prepared = await app.caller.providerMutations.prepare({
          tabId: read.tab.id,
          operationId: read.operationId,
          snapshotId: read.state.snapshotId,
          changes: [
            { kind: 'update', rowToken: read.state.rowTokens[0]!, values: { c1: value('b') } }
          ]
        });
        expect(prepared.counts.updates).toBe(1);
      });

      it('a prepare of 101 changes is EDIT_INPUT_INVALID and writes nothing; 100 inserts apply', async () => {
        const name = `limit_${server}`;
        await table(name);
        const read = await readOf(`SELECT * FROM se_route.${name} ORDER BY id`);
        const inserts = (from: number, count: number) =>
          Array.from({ length: count }, (_, i) => ({
            kind: 'insert' as const,
            draftId: `n${from + i}`,
            values: { a1: value(String(from + i)), a2: value(`row ${from + i}`) }
          }));
        const tooMany = await rejection(
          app.caller.providerMutations.prepare({
            tabId: read.tab.id,
            operationId: read.operationId,
            snapshotId: read.state.snapshotId,
            changes: inserts(300, 101)
          })
        );
        expect(appCode(tooMany)).toBe('EDIT_INPUT_INVALID');
        expect(await rowsOf(name)).toHaveLength(2);
        const prepared = await app.caller.providerMutations.prepare({
          tabId: read.tab.id,
          operationId: read.operationId,
          snapshotId: read.state.snapshotId,
          changes: inserts(100, 100)
        });
        expect(prepared.counts.inserts).toBe(100);
        const answer = await app.caller.providerMutations.applyBatch({
          tabId: read.tab.id,
          previewId: prepared.previewId,
          expectedDigest: prepared.digest,
          operationId: `edit-limit-${Math.random().toString(36).slice(2, 8)}`
        });
        expect(answer).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '100' }
        });
        expect(await rowsOf(name)).toHaveLength(102);
      });

      it('after a restart the read is expired; a cloned tab and another tab have no authority', async () => {
        const name = `bound_${server}`;
        await table(name);
        const connectionId = await profile(server);
        const read = await readOf(`SELECT * FROM se_route.${name} ORDER BY id`, connectionId);
        const changes = [{ kind: 'delete' as const, rowToken: read.state.rowTokens[0]! }];

        const restarted = await createTestApp('pg-edit-restart', { storePath: app.dbPath });
        try {
          expect(
            await restarted.caller.providerMutations.editState({
              tabId: read.tab.id,
              operationId: read.operationId
            })
          ).toEqual({ editable: false, refusal: 'expired' });
          const after = await rejection(
            restarted.caller.providerMutations.prepare({
              tabId: read.tab.id,
              operationId: read.operationId,
              snapshotId: read.state.snapshotId,
              changes
            })
          );
          expect(appCode(after)).toBe('EDIT_SNAPSHOT_EXPIRED');
        } finally {
          await restarted.cleanup();
        }

        // A clone holds no result, so the read's operation is not its own.
        const clone = await app.caller.tab.clone({ id: read.tab.id });
        expect(
          await app.caller.providerMutations.editState({
            tabId: clone.id,
            operationId: read.operationId
          })
        ).toEqual({ editable: false, refusal: 'expired' });
        const cloned = await rejection<{ code: string }>(
          app.caller.providerMutations.prepare({
            tabId: clone.id,
            operationId: read.operationId,
            snapshotId: read.state.snapshotId,
            changes
          })
        );
        expect(cloned.code).toBe('CONFLICT');

        // Tab B, with a read of its own, cannot name tab A's operation or snapshot.
        const other = await readOf(`SELECT * FROM se_route.${name} ORDER BY id`, connectionId);
        const otherTab = await rejection<{ code: string }>(
          app.caller.providerMutations.prepare({
            tabId: other.tab.id,
            operationId: read.operationId,
            snapshotId: read.state.snapshotId,
            changes
          })
        );
        expect(otherTab.code).toBe('CONFLICT');
        const otherSnapshot = await rejection(
          app.caller.providerMutations.prepare({
            tabId: other.tab.id,
            operationId: other.operationId,
            snapshotId: read.state.snapshotId,
            changes
          })
        );
        expect(appCode(otherSnapshot)).toBe('EDIT_INPUT_INVALID');
        expect(await rowsOf(name)).toHaveLength(2);
      });
    });
  }
});

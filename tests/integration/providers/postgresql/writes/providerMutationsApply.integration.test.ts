import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PgEditValue, PgRowChange } from '@shared/providers/postgresql/postgresqlEdit';
import { type broadcastEvent, subscribe } from '@sidecar/platform/eventBus';
import { getTelemetry } from '@sidecar/telemetry';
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
import { startCommitDropProxy } from '../../../../../scripts/lib/fixtures/commitDropProxy';

/**
 * `providerMutations.applyBatch` over the fixture: a reviewed batch runs once in one transaction
 * with its receipt, its log row and its events, and never writes the tab's result; a row another
 * session changed, a constraint, a table changed under the lock and a trigger that skips a change
 * roll the whole batch back; Stop before COMMIT rolls back; a lost COMMIT reply is unknown, and
 * after a restart the same operation answers its receipt. The admin role makes the schema
 * `se_apply`; the writer role runs every case.
 */

const up = await postgresFixtureUp();
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `op-apply-${RUN}-${++operations}`;

async function admin(server: Server, sql: string) {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)) as unknown as { rows: Record<string, unknown>[] };
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin(
      server,
      `DROP SCHEMA IF EXISTS se_apply CASCADE;
       CREATE SCHEMA se_apply;
       GRANT USAGE ON SCHEMA se_apply TO monghoul_writer;`
    );
  }
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, 'DROP SCHEMA IF EXISTS se_apply CASCADE');
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-apply-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(
  server: Server,
  port: number = FIXTURE_SERVERS[server].port
): Promise<string> {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES.writer.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-write'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `apply-${server}-${port}`,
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

/** A fresh table of its own: `id`, `label`, `note`, and a default `stamp`. */
async function table(server: Server, name: string, extra = '') {
  await admin(
    server,
    `DROP TABLE IF EXISTS se_apply.${name} CASCADE;
     CREATE TABLE se_apply.${name} (id integer PRIMARY KEY, label text NOT NULL, note text, stamp text DEFAULT 'd');
     INSERT INTO se_apply.${name} (id, label, note) VALUES (1, 'a', NULL), (2, 'b', 'x'), (3, 'c', '');
     GRANT ALL ON se_apply.${name} TO monghoul_writer;
     ${extra}`
  );
}

/** A draft of `sql`, its read (a window past the first row with `rowOffset`), and its edit facts. */
async function readOf(connectionId: string, sql: string, rowOffset?: number) {
  const tab = await app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: null,
      text: sql,
      parameters: []
    }
  });
  const operationId = nextId();
  await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId,
    ...(rowOffset ? { rowOffset } : {})
  });
  const state = await app.caller.providerMutations.editState({ tabId: tab.id, operationId });
  if (!state.editable) throw new Error(`refused: ${state.refusal}`);
  return { tab, operationId, state };
}

type Read = Awaited<ReturnType<typeof readOf>>;

async function prepare(read: Read, changes: (tokens: string[]) => PgRowChange[]) {
  return app.caller.providerMutations.prepare({
    tabId: read.tab.id,
    operationId: read.operationId,
    snapshotId: read.state.snapshotId,
    changes: changes(read.state.rowTokens)
  });
}

function apply(
  read: Read,
  prepared: { previewId: string; digest: string },
  operationId = nextId(),
  on: TestApp = app
) {
  return on.caller.providerMutations.applyBatch({
    tabId: read.tab.id,
    previewId: prepared.previewId,
    expectedDigest: prepared.digest,
    operationId
  });
}

function watch() {
  const seen: Parameters<typeof broadcastEvent>[0][] = [];
  const stop = subscribe((event) => seen.push(event));
  return { seen, stop };
}

const appCode = (error: unknown) => (error as { cause?: { code?: string } }).cause?.code ?? null;

const value = (text: string): PgEditValue => ({ kind: 'value', text });

async function rowsOf(server: Server, name: string) {
  return (await admin(server, `SELECT id, label, note FROM se_apply.${name} ORDER BY id`)).rows;
}

describe.skipIf(!up)('providerMutations.apply', () => {
  for (const server of SERVERS) {
    describe(server, () => {
      it('applies a mixed batch once, with its receipt, its log row and its events', async () => {
        const name = `mixed_${server}`;
        await table(
          server,
          name,
          `CREATE TABLE se_apply.${name}_child (id integer PRIMARY KEY, parent integer REFERENCES se_apply.${name} (id) ON DELETE CASCADE);
           INSERT INTO se_apply.${name}_child VALUES (10, 1), (11, 1);
           CREATE FUNCTION se_apply.${name}_bang() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN NEW.label := NEW.label || '!'; RETURN NEW; END $$;
           CREATE TRIGGER bang BEFORE INSERT OR UPDATE ON se_apply.${name}
             FOR EACH ROW EXECUTE FUNCTION se_apply.${name}_bang();`
        );
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const prepared = await prepare(read, ([first, second]): PgRowChange[] => [
          { kind: 'update', rowToken: second!, values: { c2: value('n') } },
          { kind: 'delete', rowToken: first! },
          { kind: 'insert', draftId: 'd1', values: { a1: value('9'), a2: value('new') } }
        ]);
        const events = watch();
        const operationId = nextId();
        const answer = await apply(read, prepared, operationId);
        events.stop();

        expect(answer).toMatchObject({
          operationId,
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '3', command: 'ROW CHANGES' }
        });
        // One returned row a change, in the batch's order, with the trigger's and the default's
        // values; the cascade's child rows are not counted.
        const rows = answer.result.payload?.kind === 'tabular' ? answer.result.payload.rows : [];
        expect(rows.map((row) => row.slice(0, 4))).toEqual([
          ['1', 'a', null, 'd'],
          ['2', 'b!', 'n', 'd'],
          ['9', 'new!', null, 'd']
        ]);
        expect(await rowsOf(server, name)).toEqual([
          { id: 2, label: 'b!', note: 'n' },
          { id: 3, label: 'c', note: '' },
          { id: 9, label: 'new!', note: null }
        ]);
        expect(
          (await admin(server, `SELECT count(*)::int AS n FROM se_apply.${name}_child`)).rows[0]
        ).toEqual({ n: 0 });

        const receipt = app.runtime.writeReceipts.get(operationId);
        expect(receipt).toMatchObject({
          phase: 'committed',
          command: 'ROW CHANGES',
          affectedRows: '3',
          requesterId: 'user',
          submittedDigest: prepared.digest,
          requestDigest: prepared.digest,
          sourceTabId: read.tab.id
        });
        // One `mutation` row from the grid, with the placeholder SQL and no value.
        const log = app.sqlite
          .query('SELECT * FROM operation_logs WHERE operation_id = ?')
          .get(operationId) as Record<string, unknown>;
        const logText = JSON.stringify(log);
        expect(log['status']).toBe('success');
        expect(logText).toContain('mutation');
        expect(logText).toContain('UPDATE ONLY');
        expect(logText).not.toContain("'new'");
        expect(logText).not.toContain('"new"');
        // No edit authority reaches the log: no preview, snapshot or row token.
        expect(logText).not.toContain(prepared.previewId);
        expect(read.state.editable && logText.includes(read.state.snapshotId)).toBe(false);
        for (const token of read.state.editable ? read.state.rowTokens : []) {
          expect(logText).not.toContain(token);
        }

        // The tab keeps the result the user edited; the read's tokens are spent.
        const tab = await app.caller.tab.get({ id: read.tab.id });
        expect(
          tab?.type === 'provider-query' &&
            (tab.result as { operationId?: string } | null)?.operationId
        ).toBe(read.operationId);
        expect(
          await app.caller.providerMutations.editState({
            tabId: read.tab.id,
            operationId: read.operationId
          })
        ).toEqual({ editable: false, refusal: 'expired' });
        expect(events.seen).toContainEqual({
          type: 'providerMutations:complete',
          payload: {
            operationId,
            tabId: read.tab.id,
            snapshotId: read.state.snapshotId,
            outcome: 'committed'
          }
        });
        expect(events.seen.some((event) => event.type === 'providerData:changed')).toBe(true);

        // The same operation answers its own run and writes nothing again.
        const again = await apply(read, prepared, operationId);
        expect(again).toMatchObject({ operationId, status: 'success' });
        expect(await rowsOf(server, name)).toHaveLength(3);
        // Another operation on the used preview is refused.
        const other = await rejection(apply(read, prepared));
        expect(appCode(other)).toBe('MUTATION_CONSUMED');
      });

      it('a row another session changed, and a constraint, roll the whole batch back and keep the draft', async () => {
        const name = `conflict_${server}`;
        await table(server, name);
        const read = await readOf(await profile(server), `SELECT * FROM se_apply.${name}`);
        const conflicted = await prepare(read, ([first, second]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { c2: value('mine') } },
          { kind: 'update', rowToken: second!, values: { c2: value('mine too') } }
        ]);
        await admin(server, `UPDATE se_apply.${name} SET note = 'theirs' WHERE id = 2`);
        const events = watch();
        const operationId = nextId();
        const answer = await apply(read, conflicted, operationId);
        events.stop();
        expect(answer).toMatchObject({
          status: 'error',
          result: {
            writeOutcome: 'rolled-back',
            error: { code: 'ROW_CONFLICT', changeIndex: 1 }
          }
        });
        expect(await rowsOf(server, name)).toEqual([
          { id: 1, label: 'a', note: null },
          { id: 2, label: 'b', note: 'theirs' },
          { id: 3, label: 'c', note: '' }
        ]);
        expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('rolled-back');
        expect(events.seen).toContainEqual(
          expect.objectContaining({
            type: 'providerMutations:complete',
            payload: expect.objectContaining({ operationId, outcome: 'rolled-back' })
          })
        );
        // The draft stays: the snapshot still answers, and a new review of row 1 can follow.
        const state = await app.caller.providerMutations.editState({
          tabId: read.tab.id,
          operationId: read.operationId
        });
        expect(state.editable).toBe(true);
        const duplicate = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { c2: value('ok') } },
          { kind: 'insert', draftId: 'dup', values: { a1: value('3'), a2: value('dup') } }
        ]);
        const failed = await apply(read, duplicate);
        expect(failed).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { sqlState: '23505', changeIndex: 1 } }
        });
        expect((await rowsOf(server, name))[0]).toEqual({ id: 1, label: 'a', note: null });
      });

      it('a table changed after the review is SCHEMA_CHANGED under the lock', async () => {
        const name = `schema_${server}`;
        await table(server, name);
        const read = await readOf(await profile(server), `SELECT * FROM se_apply.${name}`);
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { c2: value('n') } }
        ]);
        await admin(server, `ALTER TABLE se_apply.${name} ADD COLUMN extra integer`);
        const answer = await apply(read, prepared);
        expect(answer).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { code: 'SCHEMA_CHANGED' } }
        });
        expect((await rowsOf(server, name))[0]).toEqual({ id: 1, label: 'a', note: null });
      });

      it('a trigger that skips a change rolls the batch back', async () => {
        const name = `skip_${server}`;
        await table(
          server,
          name,
          `CREATE FUNCTION se_apply.${name}_skip() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN IF NEW.label = 'skip' OR NEW.note = 'skip' THEN RETURN NULL; END IF; RETURN NEW; END $$;
           CREATE TRIGGER skip BEFORE INSERT OR UPDATE ON se_apply.${name}
             FOR EACH ROW EXECUTE FUNCTION se_apply.${name}_skip();`
        );
        const read = await readOf(await profile(server), `SELECT * FROM se_apply.${name}`);
        const update = await apply(
          read,
          await prepare(read, ([first, second]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c2: value('kept?') } },
            { kind: 'update', rowToken: second!, values: { c2: value('skip') } }
          ])
        );
        expect(update).toMatchObject({
          status: 'error',
          result: { error: { code: 'ROW_CONFLICT', changeIndex: 1 } }
        });
        const insert = await apply(
          read,
          await prepare(read, (): PgRowChange[] => [
            { kind: 'insert', draftId: 'n', values: { a1: value('7'), a2: value('skip') } }
          ])
        );
        expect(insert).toMatchObject({
          status: 'error',
          result: {
            error: {
              code: 'ROW_CONFLICT',
              message: 'A trigger skipped this new row, so nothing was applied.'
            }
          }
        });
        expect(await rowsOf(server, name)).toHaveLength(3);
        expect((await rowsOf(server, name))[0]).toEqual({ id: 1, label: 'a', note: null });
      });

      it('one output budget covers every returned row of the batch', async () => {
        const name = `budget_${server}`;
        // A trigger makes each returned value 1 MiB, so ten rows pass the 8 MiB envelope.
        await table(
          server,
          name,
          `INSERT INTO se_apply.${name} (id, label) SELECT g, 'r' FROM generate_series(4, 10) g;
           CREATE FUNCTION se_apply.${name}_big() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN NEW.note := repeat('x', 1048576); RETURN NEW; END $$;
           CREATE TRIGGER big BEFORE UPDATE ON se_apply.${name}
             FOR EACH ROW EXECUTE FUNCTION se_apply.${name}_big();`
        );
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const answer = await apply(
          read,
          await prepare(read, (tokens) =>
            tokens.map(
              (token): PgRowChange => ({
                kind: 'update',
                rowToken: token,
                values: { c2: value('y') }
              })
            )
          )
        );
        expect(answer).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '10' }
        });
        const payload = answer.result.payload;
        if (payload?.kind !== 'tabular') throw new Error('no rows');
        expect(payload.completeness.rowsComplete && payload.completeness.valuesComplete).toBe(
          false
        );
        expect(JSON.stringify(answer.result).length).toBeLessThan(9 * 1024 * 1024);
      });

      it('Stop before COMMIT rolls the batch back', async () => {
        const name = `stop_${server}`;
        await table(
          server,
          name,
          `CREATE FUNCTION se_apply.${name}_slow() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN IF NEW.note = 'slow' THEN PERFORM pg_sleep(5); END IF; RETURN NEW; END $$;
           CREATE TRIGGER slow BEFORE UPDATE ON se_apply.${name}
             FOR EACH ROW EXECUTE FUNCTION se_apply.${name}_slow();`
        );
        const read = await readOf(await profile(server), `SELECT * FROM se_apply.${name}`);
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { c2: value('slow') } }
        ]);
        const operationId = nextId();
        const running = apply(read, prepared, operationId);
        for (let i = 0; i < 200; i++) {
          const active = await admin(
            server,
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND query LIKE 'UPDATE ONLY "se_apply"."${name}"%'`
          );
          if ((active.rows[0] as { n: number }).n > 0) break;
          await Bun.sleep(25);
        }
        await app.caller.tab.stopOperation({ operationId });
        expect(await running).toMatchObject({
          status: 'cancelled',
          result: { writeOutcome: 'rolled-back' }
        });
        expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('rolled-back');
        expect((await rowsOf(server, name))[0]).toEqual({ id: 1, label: 'a', note: null });
      });

      it('a second review while an apply runs is refused, and no preview outlives its snapshot', async () => {
        const name = `twice_${server}`;
        await admin(
          server,
          `DROP TABLE IF EXISTS se_apply.${name} CASCADE;
           CREATE TABLE se_apply.${name} (id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, label text NOT NULL);
           INSERT INTO se_apply.${name} (label) VALUES ('a');
           CREATE FUNCTION se_apply.${name}_slow() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN PERFORM pg_sleep(1.5); RETURN NEW; END $$;
           CREATE TRIGGER slow BEFORE INSERT ON se_apply.${name} FOR EACH ROW EXECUTE FUNCTION se_apply.${name}_slow();
           GRANT ALL ON se_apply.${name} TO monghoul_writer;`
        );
        const read = await readOf(await profile(server), `SELECT * FROM se_apply.${name}`);
        const changes = (): PgRowChange[] => [
          { kind: 'insert', draftId: 'd1', values: { a2: value('new row') } }
        ];
        const first = await prepare(read, changes);
        const running = apply(read, first);
        await Bun.sleep(400);
        // A second window reviews the same draft while the first apply runs.
        expect(appCode(await rejection(prepare(read, changes)))).toBe('MUTATION_CONSUMED');
        expect(await running).toMatchObject({ status: 'success' });
        // The read's tokens are spent: no review of them is taken again.
        expect(appCode(await rejection(prepare(read, changes)))).toBe('EDIT_SNAPSHOT_EXPIRED');
        expect(
          (
            await admin(
              server,
              `SELECT count(*)::int AS n FROM se_apply.${name} WHERE label = 'new row'`
            )
          ).rows[0]
        ).toEqual({ n: 1 });
      }, 60_000);

      it('a row whose char(5) key is shorter than 5 is found and updated', async () => {
        const name = `padded_${server}`;
        await admin(
          server,
          `DROP TABLE IF EXISTS se_apply.${name} CASCADE;
           CREATE TABLE se_apply.${name} (code character(5) PRIMARY KEY, label text NOT NULL);
           INSERT INTO se_apply.${name} VALUES ('abc', 'a');
           GRANT ALL ON se_apply.${name} TO monghoul_writer;`
        );
        const read = await readOf(await profile(server), `SELECT * FROM se_apply.${name}`);
        const answer = await apply(
          read,
          await prepare(read, ([first]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c1: value('changed') } }
          ])
        );
        expect(answer).toMatchObject({ status: 'success' });
        expect(
          (await admin(server, `SELECT label FROM se_apply.${name} WHERE code = 'abc'`)).rows[0]
        ).toEqual({ label: 'changed' });
      }, 60_000);

      it('an edit of a later window changes its own row, and no row of the first window', async () => {
        const name = `window_${server}`;
        await table(server, name);
        // The window from the second row: rows 2 and 3.
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`,
          1
        );
        expect(read.state.rowTokens).toHaveLength(2);
        const answer = await apply(
          read,
          await prepare(read, ([first]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c2: value('second') } }
          ])
        );
        expect(answer).toMatchObject({ status: 'success' });
        expect(await rowsOf(server, name)).toEqual([
          { id: 1, label: 'a', note: null },
          { id: 2, label: 'b', note: 'second' },
          { id: 3, label: 'c', note: '' }
        ]);
      }, 60_000);

      it('a grid apply answers MCP with no value, and names the code only in the operations list', async () => {
        const name = `leak_${server}`;
        await table(
          server,
          name,
          `ALTER TABLE se_apply.${name} ADD CONSTRAINT no_secret CHECK (label <> 'secret-x');`
        );
        const read = await readOf(await profile(server), `SELECT * FROM se_apply.${name}`);
        const operationId = nextId();
        const answer = await apply(
          read,
          await prepare(read, ([first]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c1: value('secret-x') } }
          ]),
          operationId
        );
        // The window that applied gets the whole error.
        expect(answer.result.error?.detail).toContain('secret-x');
        const kept = await app.runtime.operationResults.read(operationId);
        expect(kept).toMatchObject({ kind: 'available', payloadAvailability: 'suppressed' });
        expect(JSON.stringify(kept)).not.toContain('secret-x');
        const mcp = await app.connectMCP();
        const got = await mcp.callTool({ name: 'result_get', arguments: { operationId } });
        expect(JSON.stringify(got)).not.toContain('secret-x');
        const operations = app.operationsModel.getAll().filter((op) => op.id === operationId);
        expect(JSON.stringify(operations)).not.toContain('secret-x');
      }, 60_000);

      it('a lost COMMIT reply is unknown; after a restart the operation answers its receipt', async () => {
        const name = `lost_${server}`;
        await table(server, name);
        // The read and the prepare commit on a metadata client: only the apply's COMMIT is lost.
        let dropping = false;
        const proxy = await startCommitDropProxy(
          { host: fixtureHost(), port: FIXTURE_SERVERS[server].port },
          0,
          () => dropping
        );
        try {
          const read = await readOf(
            await profile(server, proxy.port),
            `SELECT * FROM se_apply.${name}`
          );
          const prepared = await prepare(read, ([first]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c2: value('maybe') } }
          ]);
          const events = watch();
          const operationId = nextId();
          dropping = true;
          const answer = await apply(read, prepared, operationId);
          dropping = false;
          events.stop();
          expect(proxy.dropped()).toBe(true);
          expect(answer).toMatchObject({
            status: 'unknown',
            result: { writeOutcome: 'unknown', error: { code: 'WRITE_OUTCOME_UNKNOWN' } }
          });
          expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('unknown');
          expect(events.seen).toContainEqual(
            expect.objectContaining({
              type: 'providerMutations:complete',
              payload: expect.objectContaining({ operationId, outcome: 'unknown' })
            })
          );
          // The tokens are spent: an unknown batch may have committed.
          expect(
            await app.caller.providerMutations.editState({
              tabId: read.tab.id,
              operationId: read.operationId
            })
          ).toEqual({ editable: false, refusal: 'expired' });

          const restarted = await createTestApp('pg-apply-restart', { storePath: app.dbPath });
          try {
            const again = await apply(read, prepared, operationId, restarted);
            expect(again).toMatchObject({ operationId, status: 'unknown' });
            const fresh = await rejection(apply(read, prepared, nextId(), restarted));
            expect(appCode(fresh)).toBe('PREVIEW_EXPIRED');
            expect((await rowsOf(server, name))[0]).toEqual({ id: 1, label: 'a', note: 'maybe' });
          } finally {
            await restarted.cleanup();
          }
        } finally {
          await proxy.close();
        }
      });
    });
  }
});

/** A second admin session that stays open, for a lock that must last while an apply runs. */
async function session(server: Server) {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  return client;
}

/** Waits until a backend of the writer runs a statement like `pattern` and waits on a lock. */
async function waitsOnLock(server: Server, pattern: string) {
  for (let i = 0; i < 200; i++) {
    const waiting = await admin(
      server,
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE usename = 'monghoul_writer' AND wait_event_type = 'Lock' AND query LIKE '${pattern}'`
    );
    if ((waiting.rows[0] as { n: number }).n > 0) return;
    await Bun.sleep(25);
  }
  throw new Error(`no statement like ${pattern} waits on a lock`);
}

const countOf = async (server: Server, sql: string) =>
  ((await admin(server, `SELECT count(*)::int AS n FROM ${sql}`)).rows[0] as { n: number }).n;

describe.skipIf(!up)('providerMutations.apply: edge cases', () => {
  for (const server of SERVERS) {
    describe(server, () => {
      it('a policy hides a row and refuses a new row; the refused batch rolls back with 42501', async () => {
        const name = `rls_${server}`;
        await table(
          server,
          name,
          `ALTER TABLE se_apply.${name} ENABLE ROW LEVEL SECURITY;
           CREATE POLICY some_rows ON se_apply.${name} FOR ALL TO monghoul_writer
             USING (id <> 2) WITH CHECK (label <> 'bad');`
        );
        const connectionId = await profile(server);
        const sql = `SELECT * FROM se_apply.${name} ORDER BY id`;
        const read = await readOf(connectionId, sql);
        // Row 2 is not in the read: the policy hides it from the writer.
        expect(read.state.rowTokens).toHaveLength(2);
        const committed = await apply(
          read,
          await prepare(read, ([first]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c2: value('n') } }
          ])
        );
        expect(committed).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '1' }
        });
        // The commit spent the read's tokens: a new read reviews the next batch.
        const again = await readOf(connectionId, sql);
        const refused = await apply(
          again,
          await prepare(again, ([, third]): PgRowChange[] => [
            { kind: 'update', rowToken: third!, values: { c2: value('n3') } },
            { kind: 'insert', draftId: 'bad', values: { a1: value('4'), a2: value('bad') } }
          ])
        );
        expect(refused).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { sqlState: '42501', changeIndex: 1 } }
        });
        expect(await rowsOf(server, name)).toEqual([
          { id: 1, label: 'a', note: 'n' },
          { id: 2, label: 'b', note: 'x' },
          { id: 3, label: 'c', note: '' }
        ]);
      });

      it('a row another session deleted after the read is ROW_CONFLICT; the batch rolls back and the snapshot answers', async () => {
        const name = `deleted_${server}`;
        await table(server, name);
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const prepared = await prepare(read, ([first, second]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { c2: value('mine') } },
          { kind: 'update', rowToken: second!, values: { c2: value('mine too') } }
        ]);
        await admin(server, `DELETE FROM se_apply.${name} WHERE id = 2`);
        const answer = await apply(read, prepared);
        expect(answer).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { code: 'ROW_CONFLICT', changeIndex: 1 } }
        });
        expect(await rowsOf(server, name)).toEqual([
          { id: 1, label: 'a', note: null },
          { id: 3, label: 'c', note: '' }
        ]);
        expect(
          (
            await app.caller.providerMutations.editState({
              tabId: read.tab.id,
              operationId: read.operationId
            })
          ).editable
        ).toBe(true);
      });

      it('a policy that hides a row after the read is ROW_CONFLICT; the batch rolls back and the snapshot answers', async () => {
        const name = `hidden_${server}`;
        await table(
          server,
          name,
          `ALTER TABLE se_apply.${name} ENABLE ROW LEVEL SECURITY;
           CREATE POLICY see ON se_apply.${name} FOR ALL TO monghoul_writer USING (true);`
        );
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        expect(read.state.rowTokens).toHaveLength(3);
        const prepared = await prepare(read, ([first, second]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { c2: value('mine') } },
          { kind: 'update', rowToken: second!, values: { c2: value('mine too') } }
        ]);
        // The RLS flags stay the same, so the fingerprint does too; the policy body changes.
        await admin(server, `ALTER POLICY see ON se_apply.${name} USING (id <> 2)`);
        const answer = await apply(read, prepared);
        expect(answer).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { code: 'ROW_CONFLICT', changeIndex: 1 } }
        });
        expect(await rowsOf(server, name)).toEqual([
          { id: 1, label: 'a', note: null },
          { id: 2, label: 'b', note: 'x' },
          { id: 3, label: 'c', note: '' }
        ]);
        expect(
          (
            await app.caller.providerMutations.editState({
              tabId: read.tab.id,
              operationId: read.operationId
            })
          ).editable
        ).toBe(true);
      });

      const laterChanges: [string, (table: string) => string][] = [
        ['a new rewrite rule', (t) => `CREATE RULE noop AS ON DELETE TO ${t} DO INSTEAD NOTHING`],
        ['row level security turned on', (t) => `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`],
        ['a column grant taken away', (t) => `REVOKE UPDATE (note) ON ${t} FROM monghoul_writer`]
      ];
      for (const [i, [label, change]] of laterChanges.entries()) {
        it(`${label} after the review is SCHEMA_CHANGED at apply, and the table is unchanged`, async () => {
          const name = `later_${i}_${server}`;
          const qualified = `se_apply.${name}`;
          // Grants by column, so a column REVOKE changes what the login may update.
          await table(
            server,
            name,
            `REVOKE ALL ON ${qualified} FROM monghoul_writer;
             GRANT SELECT, INSERT, DELETE ON ${qualified} TO monghoul_writer;
             GRANT UPDATE (label, note) ON ${qualified} TO monghoul_writer;`
          );
          const read = await readOf(
            await profile(server),
            `SELECT * FROM ${qualified} ORDER BY id`
          );
          const prepared = await prepare(read, ([first]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c1: value('n') } }
          ]);
          await admin(server, change(qualified));
          const answer = await apply(read, prepared);
          expect(answer).toMatchObject({
            status: 'error',
            result: { writeOutcome: 'rolled-back', error: { code: 'SCHEMA_CHANGED' } }
          });
          expect(await rowsOf(server, name)).toEqual([
            { id: 1, label: 'a', note: null },
            { id: 2, label: 'b', note: 'x' },
            { id: 3, label: 'c', note: '' }
          ]);
        });
      }

      it('a table dropped and made again with the same name, key and rows is SCHEMA_CHANGED; the new table is unchanged', async () => {
        const name = `again_${server}`;
        await table(server, name);
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { c2: value('n') } },
          { kind: 'delete', rowToken: read.state.rowTokens[2]! }
        ]);
        // The same DDL and rows again: only the table's OID is new.
        await table(server, name);
        const answer = await apply(read, prepared);
        expect(answer).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { code: 'SCHEMA_CHANGED' } }
        });
        expect(await rowsOf(server, name)).toEqual([
          { id: 1, label: 'a', note: null },
          { id: 2, label: 'b', note: 'x' },
          { id: 3, label: 'c', note: '' }
        ]);
      });

      it('a deferred foreign key that fails at COMMIT rolls the whole batch back', async () => {
        const name = `deferred_${server}`;
        await table(
          server,
          name,
          `CREATE TABLE se_apply.${name}_ref (id integer PRIMARY KEY);
           INSERT INTO se_apply.${name}_ref VALUES (1);
           ALTER TABLE se_apply.${name} ADD COLUMN ref integer
             REFERENCES se_apply.${name}_ref (id) DEFERRABLE INITIALLY DEFERRED;`
        );
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const answer = await apply(
          read,
          await prepare(read, ([first]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c2: value('n') } },
            {
              kind: 'insert',
              draftId: 'orphan',
              values: { a1: value('9'), a2: value('x'), a5: value('999') }
            }
          ])
        );
        expect(answer).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { sqlState: '23503' } }
        });
        expect(await rowsOf(server, name)).toEqual([
          { id: 1, label: 'a', note: null },
          { id: 2, label: 'b', note: 'x' },
          { id: 3, label: 'c', note: '' }
        ]);
      });

      it('a not-null and a foreign key violation each roll the whole batch back', async () => {
        const name = `violations_${server}`;
        await table(
          server,
          name,
          `CREATE TABLE se_apply.${name}_ref (id integer PRIMARY KEY);
           INSERT INTO se_apply.${name}_ref VALUES (1);
           ALTER TABLE se_apply.${name} ADD COLUMN ref integer REFERENCES se_apply.${name}_ref (id);`
        );
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const notNull = await apply(
          read,
          await prepare(read, ([first, second]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c2: value('n') } },
            { kind: 'update', rowToken: second!, values: { c1: { kind: 'null' } } }
          ])
        );
        expect(notNull).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { sqlState: '23502', changeIndex: 1 } }
        });
        const foreignKey = await apply(
          read,
          await prepare(read, ([first, second]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c2: value('n') } },
            { kind: 'update', rowToken: second!, values: { c4: value('999') } }
          ])
        );
        expect(foreignKey).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { sqlState: '23503', changeIndex: 1 } }
        });
        expect(await rowsOf(server, name)).toEqual([
          { id: 1, label: 'a', note: null },
          { id: 2, label: 'b', note: 'x' },
          { id: 3, label: 'c', note: '' }
        ]);
      });

      it('two applies in flight claim one operation; another ID on the same preview is MUTATION_CONSUMED', async () => {
        const name = `inflight_${server}`;
        await admin(
          server,
          `DROP TABLE IF EXISTS se_apply.${name} CASCADE;
           CREATE TABLE se_apply.${name} (id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, label text NOT NULL);
           CREATE FUNCTION se_apply.${name}_slow() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN PERFORM pg_sleep(1.5); RETURN NEW; END $$;
           CREATE TRIGGER slow BEFORE INSERT ON se_apply.${name} FOR EACH ROW EXECUTE FUNCTION se_apply.${name}_slow();
           GRANT ALL ON se_apply.${name} TO monghoul_writer;`
        );
        const read = await readOf(await profile(server), `SELECT * FROM se_apply.${name}`);
        const prepared = await prepare(read, (): PgRowChange[] => [
          { kind: 'insert', draftId: 'd1', values: { a2: value('once') } }
        ]);
        const operationId = nextId();
        const first = apply(read, prepared, operationId);
        for (let i = 0; i < 200; i++) {
          const active = await countOf(
            server,
            `pg_stat_activity WHERE state = 'active' AND query LIKE 'INSERT INTO "se_apply"."${name}"%'`
          );
          if (active > 0) break;
          await Bun.sleep(25);
        }
        // A double-click and a second window, while the first apply runs.
        const [second, other] = await Promise.all([
          apply(read, prepared, operationId),
          rejection(apply(read, prepared))
        ]);
        expect(appCode(other)).toBe('MUTATION_CONSUMED');
        const answer = await first;
        expect(answer).toMatchObject({
          operationId,
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '1' }
        });
        expect(second).toMatchObject({ operationId, status: 'success' });
        expect(await countOf(server, `se_apply.${name} WHERE label = 'once'`)).toBe(1);
      }, 60_000);

      it('after a restart a committed operation answers its receipt with no replay; another digest is a conflict', async () => {
        const name = `receipt_${server}`;
        await table(server, name);
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { c2: value('once') } }
        ]);
        const operationId = nextId();
        expect(await apply(read, prepared, operationId)).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '1' }
        });
        const versionOf = async () =>
          (await admin(server, `SELECT xmin::text AS x FROM se_apply.${name} WHERE id = 1`))
            .rows[0]?.['x'];
        const version = await versionOf();

        const restarted = await createTestApp('pg-apply-restart-committed', {
          storePath: app.dbPath
        });
        try {
          const again = await apply(read, prepared, operationId, restarted);
          expect(again).toMatchObject({
            operationId,
            status: 'success',
            result: { writeOutcome: 'committed', affectedRows: '1' }
          });
          // No replay: the row keeps the version of the first commit.
          expect(await versionOf()).toBe(version);
          const otherDigest = prepared.digest.replace(/^./, (c) => (c === '0' ? '1' : '0'));
          const conflict = await rejection<{ code?: string }>(
            apply(
              read,
              { previewId: prepared.previewId, digest: otherDigest },
              operationId,
              restarted
            )
          );
          expect(conflict.code).toBe('CONFLICT');
          expect(await versionOf()).toBe(version);
          expect((await rowsOf(server, name))[0]).toEqual({ id: 1, label: 'a', note: 'once' });
        } finally {
          await restarted.cleanup();
        }
      });

      it('an update and a delete on a composite, mixed-case, non-ASCII key change only their rows', async () => {
        const qualified = `se_apply."Mixed Key ${server}"`;
        await admin(
          server,
          `DROP TABLE IF EXISTS ${qualified};
           CREATE TABLE ${qualified} ("Region" text, "n" integer, label text, PRIMARY KEY ("Region", "n"));
           INSERT INTO ${qualified} VALUES ('eu-West', 1, 'a'), ('eu-West', 2, 'b'), ('ÜS', 1, 'c');
           GRANT ALL ON ${qualified} TO monghoul_writer;`
        );
        const order = 'ORDER BY n, "Region" COLLATE "C"';
        const read = await readOf(await profile(server), `SELECT * FROM ${qualified} ${order}`);
        // The rows in order: ('eu-West', 1), ('ÜS', 1), ('eu-West', 2).
        const answer = await apply(
          read,
          await prepare(read, ([, us, second]): PgRowChange[] => [
            { kind: 'update', rowToken: us!, values: { c2: value('ü') } },
            { kind: 'delete', rowToken: second! }
          ])
        );
        expect(answer).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '2' }
        });
        expect(
          (await admin(server, `SELECT "Region" AS region, n, label FROM ${qualified} ${order}`))
            .rows
        ).toEqual([
          { region: 'eu-West', n: 1, label: 'a' },
          { region: 'ÜS', n: 1, label: 'ü' }
        ]);
      });

      it('an insert into an empty table commits with the defaults of the server; a missing required field is refused first', async () => {
        const name = `empty_${server}`;
        await admin(
          server,
          `DROP TABLE IF EXISTS se_apply.${name};
           CREATE TABLE se_apply.${name} (id integer PRIMARY KEY, label text NOT NULL, stamp text DEFAULT 'd',
             made timestamptz NOT NULL DEFAULT now());
           GRANT ALL ON se_apply.${name} TO monghoul_writer;`
        );
        const read = await readOf(await profile(server), `SELECT * FROM se_apply.${name}`);
        expect(read.state.rowTokens).toEqual([]);
        const missing = await rejection(
          prepare(read, (): PgRowChange[] => [
            { kind: 'insert', draftId: 'n', values: { a1: value('1') } }
          ])
        );
        expect(appCode(missing)).toBe('EDIT_INPUT_INVALID');
        expect(await countOf(server, `se_apply.${name}`)).toBe(0);
        const answer = await apply(
          read,
          await prepare(read, (): PgRowChange[] => [
            { kind: 'insert', draftId: 'n', values: { a1: value('1'), a2: value('first') } }
          ])
        );
        expect(answer).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '1' }
        });
        const rows = answer.result.payload?.kind === 'tabular' ? answer.result.payload.rows : [];
        expect(rows).toHaveLength(1);
        expect(rows[0]!.slice(0, 3)).toEqual(['1', 'first', 'd']);
        expect(rows[0]![3]).toEqual(expect.any(String));
        expect(await countOf(server, `se_apply.${name}`)).toBe(1);
      });

      it('an insert of defaults only is DEFAULT VALUES, and it commits', async () => {
        const name = `defaults_${server}`;
        await admin(
          server,
          `DROP TABLE IF EXISTS se_apply.${name};
           CREATE TABLE se_apply.${name} (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
             label text DEFAULT 'x', made timestamptz NOT NULL DEFAULT now());
           GRANT ALL ON se_apply.${name} TO monghoul_writer;`
        );
        const read = await readOf(await profile(server), `SELECT * FROM se_apply.${name}`);
        const prepared = await prepare(read, (): PgRowChange[] => [
          { kind: 'insert', draftId: 'n', values: {} }
        ]);
        expect(prepared.statements[0]!.sql).toStartWith(
          `INSERT INTO "se_apply"."${name}" DEFAULT VALUES`
        );
        const answer = await apply(read, prepared);
        expect(answer).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '1' }
        });
        expect((await admin(server, `SELECT id, label FROM se_apply.${name}`)).rows).toEqual([
          { id: 1, label: 'x' }
        ]);
      });

      it('a BEFORE DELETE trigger that skips a delete rolls the batch back', async () => {
        const name = `keep_${server}`;
        await table(
          server,
          name,
          `CREATE FUNCTION se_apply.${name}_keep() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN IF OLD.id = 2 THEN RETURN NULL; END IF; RETURN OLD; END $$;
           CREATE TRIGGER keep BEFORE DELETE ON se_apply.${name}
             FOR EACH ROW EXECUTE FUNCTION se_apply.${name}_keep();`
        );
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const answer = await apply(
          read,
          await prepare(read, ([first, second]): PgRowChange[] => [
            { kind: 'delete', rowToken: first! },
            { kind: 'delete', rowToken: second! }
          ])
        );
        expect(answer).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { code: 'ROW_CONFLICT', changeIndex: 1 } }
        });
        expect(await rowsOf(server, name)).toHaveLength(3);
      });

      it('the log row of a failed apply, an export of the tab and telemetry hold no draft value', async () => {
        const name = `failed_${server}`;
        await table(
          server,
          name,
          `ALTER TABLE se_apply.${name} ADD CONSTRAINT no_secret CHECK (label <> 'secret-x');`
        );
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const tracked: unknown[] = [];
        const spy = spyOn(getTelemetry(), 'track').mockImplementation((event, properties) => {
          tracked.push([event, properties]);
        });
        const dir = mkdtempSync(join(tmpdir(), 'monghoul-se10-'));
        try {
          const operationId = nextId();
          const answer = await apply(
            read,
            await prepare(read, ([first]): PgRowChange[] => [
              { kind: 'update', rowToken: first!, values: { c1: value('secret-x') } }
            ]),
            operationId
          );
          expect(answer).toMatchObject({
            status: 'error',
            result: { writeOutcome: 'rolled-back', error: { sqlState: '23514' } }
          });
          // The log row names the code only.
          const log = app.sqlite
            .query('SELECT * FROM operation_logs WHERE operation_id = ?')
            .get(operationId) as Record<string, unknown>;
          expect(log['status']).toBe('error');
          const logText = JSON.stringify(log);
          expect(logText).toContain(String(answer.result.error?.code));
          expect(logText).not.toContain('secret-x');
          // The export reads the tab's own result: the read, never the draft.
          const file = join(dir, 'rows.csv');
          const exported = await app.caller.export.exportSqlResult({
            tabId: read.tab.id,
            operationId: read.operationId,
            format: 'csv',
            grant: app.grant(file, 'write')
          });
          expect(exported).toMatchObject({ success: true, documentCount: 3 });
          const text = readFileSync(file, 'utf8');
          expect(text).toContain('b,x');
          expect(text).not.toContain('secret-x');
          expect(JSON.stringify(tracked)).not.toContain('secret-x');
          // The apply's own event: the engine and the outcome, no value.
          expect(tracked).toContainEqual([
            'mutation:applied',
            {
              provider: 'postgresql',
              success: false,
              duration_bucket: expect.any(String),
              error_category: 'other'
            }
          ]);
        } finally {
          spy.mockRestore();
          rmSync(dir, { recursive: true, force: true });
        }
      });

      it('an apply while a read of its tab runs is refused, and writes nothing', async () => {
        const name = `busy_${server}`;
        await table(server, name);
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { c2: value('n') } }
        ]);
        // A lock keeps a second read of the tab in flight.
        const lock = await session(server);
        let rerun: Promise<unknown> | undefined;
        try {
          await lock.query('BEGIN');
          await lock.query(`LOCK TABLE se_apply.${name} IN ACCESS EXCLUSIVE MODE`);
          rerun = app.caller.providerTabs
            .execute({
              tabId: read.tab.id,
              expectedRequestRevision: read.tab.requestRevision,
              selectionStart: 0,
              selectionEnd: 0,
              cursorOffset: 0,
              operationId: nextId()
            })
            .catch(() => undefined);
          await waitsOnLock(server, `%se_apply.${name}%`);
          const answer = await Promise.race([
            apply(read, prepared),
            Bun.sleep(4000).then(() => 'waited' as const)
          ]);
          expect(answer).toMatchObject({ status: 'rejected' });
        } finally {
          await lock.query('ROLLBACK');
          await lock.end();
          await rerun;
        }
        expect((await rowsOf(server, name))[0]).toEqual({ id: 1, label: 'a', note: null });
      }, 60_000);

      it('a column added while the apply waits on the table lock is SCHEMA_CHANGED', async () => {
        const name = `locked_${server}`;
        // No default: `pg_get_expr` on a default takes the table lock in the fingerprint read
        // itself, and then the fingerprint read waits for the DDL in either order.
        await admin(
          server,
          `DROP TABLE IF EXISTS se_apply.${name};
           CREATE TABLE se_apply.${name} (id integer PRIMARY KEY, label text NOT NULL, note text);
           INSERT INTO se_apply.${name} VALUES (1, 'a', NULL), (2, 'b', 'x');
           GRANT ALL ON se_apply.${name} TO monghoul_writer;`
        );
        const read = await readOf(
          await profile(server),
          `SELECT * FROM se_apply.${name} ORDER BY id`
        );
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { c2: value('n') } }
        ]);
        const lock = await session(server);
        try {
          await lock.query('BEGIN');
          await lock.query(`LOCK TABLE se_apply.${name} IN ACCESS EXCLUSIVE MODE`);
          const running = apply(read, prepared);
          // The apply waits on its AccessShareLock, after its fingerprint read if that came first.
          await waitsOnLock(server, `SELECT "id" FROM ONLY "se_apply"."${name}"%`);
          await lock.query(`ALTER TABLE se_apply.${name} ADD COLUMN extra integer`);
          await lock.query('COMMIT');
          expect(await running).toMatchObject({
            status: 'error',
            result: { writeOutcome: 'rolled-back', error: { code: 'SCHEMA_CHANGED' } }
          });
        } finally {
          await lock.query('ROLLBACK').catch(() => {});
          await lock.end();
        }
        expect((await rowsOf(server, name))[0]).toEqual({ id: 1, label: 'a', note: null });
      }, 60_000);
    });
  }
});

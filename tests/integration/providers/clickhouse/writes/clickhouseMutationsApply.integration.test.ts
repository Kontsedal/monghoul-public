import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { PgEditValue, PgRowChange } from '@shared/providers/postgresql/postgresqlEdit';
import { type broadcastEvent, subscribe } from '@sidecar/platform/eventBus';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * `providerMutations.applyBatch` of a ClickHouse draft over the fixture (the ClickHouse twin of
 * PostgreSQL's `providerMutationsApply.integration.test.ts`): a reviewed batch runs its stages once with its
 * receipt, its log row and its events; a row another session changed, a doubled key and a changed
 * table send no write; a refused first stage is rolled back with the server's text; a
 * write-protected profile needs the confirm; after a restart the operation answers its receipt.
 * The admin user makes the suite's database and tables; the writer user runs every case.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('mutapply');
const DB = suite.name;
let operations = 0;
const nextId = () => `ch-apply-${RUN}-${++operations}`;
const t = (name: string) => `si11_${RUN}_${name}`;

async function asAdmin(server: ChFixtureServer, query: string): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${host}:${CH_SERVERS[server].port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text.trim();
}

const TABLES: Record<string, string> = {
  items: `(id UInt32, label String, note Nullable(String), price Decimal(9, 2), status Enum8('new' = 1, 'old' = 2))
    ENGINE = MergeTree ORDER BY id`,
  replacing: '(id UInt32, label String, ver UInt64) ENGINE = ReplacingMergeTree(ver) ORDER BY id',
  projected: `(id UInt32, label String, PROJECTION by_label (SELECT * ORDER BY label))
    ENGINE = MergeTree ORDER BY id`
};

/** A fresh table of its own with the rows 1 `a`, 2 `b`, 3 `c`. */
async function table(server: ChFixtureServer, kind: keyof typeof TABLES, name: string) {
  await asAdmin(server, `CREATE TABLE ${DB}.${name} ${TABLES[kind]}`);
  const rows =
    kind === 'items'
      ? `(1, 'a', NULL, 1.50, 'new'), (2, 'b', 'x', 2.00, 'old'), (3, 'c', '', 3.25, 'new')`
      : kind === 'replacing'
        ? `(1, 'a', 1), (2, 'b', 1), (3, 'c', 1)`
        : `(1, 'a'), (2, 'b'), (3, 'c')`;
  await asAdmin(server, `INSERT INTO ${DB}.${name} VALUES ${rows}`);
}

async function rowsOf(server: ChFixtureServer, name: string, columns = 'id, label, note') {
  const text = await asAdmin(
    server,
    `SELECT ${columns} FROM ${DB}.${name} ORDER BY id FORMAT JSONEachRow`
  );
  return text === '' ? [] : text.split('\n').map((line) => JSON.parse(line));
}

let app: TestApp;

describe.skipIf(!up)('providerMutations.apply of a ClickHouse draft', () => {
  beforeAll(() => suite.create());
  afterAll(() => suite.drop());
  beforeEach(async () => {
    app = await createTestApp(`ch-apply-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => app.cleanup());

  async function profile(
    server: ChFixtureServer,
    options: { writeProtection?: boolean; on?: TestApp } = {}
  ) {
    const login = CH_FIXTURE_USERS.writer;
    const { id } = await (options.on ?? app).caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-apply-${Math.random().toString(36).slice(2, 8)}`,
        color: null,
        storeResultDocs: null,
        writeProtection: options.writeProtection ? { enabled: true } : null,
        savePassword: true,
        config: {
          version: 1,
          host,
          port: CH_SERVERS[server].port,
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

  /** A draft of `sql`, its read, and the read's edit facts. */
  async function readOf(connectionId: string, sql: string, rowOffset?: number) {
    const tab = await app.caller.providerTabs.create({
      connectionId,
      request: {
        version: 1,
        providerId: 'clickhouse',
        kind: 'sql',
        database: DB,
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
    const column = (name: string) => state.columns.find((c) => c.name === name)?.columnId ?? '';
    const field = (name: string) => state.insert.fields.find((f) => f.name === name)?.fieldId ?? '';
    return { tab, operationId, state, column, field };
  }

  type Read = Awaited<ReturnType<typeof readOf>>;

  function prepare(read: Read, changes: (tokens: string[]) => PgRowChange[]) {
    return app.caller.providerMutations.prepare({
      tabId: read.tab.id,
      operationId: read.operationId,
      snapshotId: read.state.editable ? read.state.snapshotId : '',
      changes: changes(read.state.editable ? read.state.rowTokens : [])
    });
  }

  function apply(
    read: Read,
    prepared: { previewId: string; digest: string },
    operationId = nextId(),
    options: { on?: TestApp; confirmed?: true } = {}
  ) {
    return (options.on ?? app).caller.providerMutations.applyBatch({
      tabId: read.tab.id,
      previewId: prepared.previewId,
      expectedDigest: prepared.digest,
      operationId,
      ...(options.confirmed ? { confirmedProtection: true } : {})
    });
  }

  function watch() {
    const seen: Parameters<typeof broadcastEvent>[0][] = [];
    const stop = subscribe((event) => seen.push(event));
    return { seen, stop };
  }

  const appCode = (error: unknown) => (error as { cause?: { code?: string } }).cause?.code ?? null;
  const value = (text: string): PgEditValue => ({ kind: 'value', text });

  async function fresh(server: ChFixtureServer, kind: keyof typeof TABLES, label: string) {
    const name = t(`${label}_${server}`);
    await table(server, kind, name);
    return name;
  }

  for (const server of CH_SERVER_NAMES) {
    describe(server, () => {
      it('applies a mixed batch once, with its receipt, its log row, its statuses and its events', async () => {
        const name = await fresh(server, 'items', 'mixed');
        const read = await readOf(await profile(server), `SELECT * FROM ${name} ORDER BY id`);
        const prepared = await prepare(read, ([first, second, third]): PgRowChange[] => [
          { kind: 'delete', rowToken: first! },
          {
            kind: 'update',
            rowToken: second!,
            values: { [read.column('label')]: value("it's"), [read.column('price')]: value('9.9') }
          },
          { kind: 'update', rowToken: third!, values: { [read.column('note')]: { kind: 'null' } } },
          {
            kind: 'insert',
            draftId: 'd1',
            values: {
              [read.field('id')]: value('9'),
              [read.field('label')]: value('new'),
              [read.field('price')]: value('1'),
              [read.field('status')]: value('old')
            }
          }
        ]);
        expect(prepared.statements.map((s) => s.kind)).toEqual(['delete', 'update', 'insert']);
        const events = watch();
        const operationId = nextId();
        const answer = await apply(read, prepared, operationId);
        events.stop();
        expect(answer).toMatchObject({
          operationId,
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '4', command: 'ROW CHANGES' }
        });
        expect(answer.result.changes?.map((c) => [c.kind, c.status])).toEqual([
          ['delete', 'applied'],
          ['update', 'applied'],
          ['update', 'applied'],
          ['insert', 'applied']
        ]);
        expect(await rowsOf(server, name, 'id, label, note, price')).toEqual([
          { id: 2, label: "it's", note: 'x', price: 9.9 },
          { id: 3, label: 'c', note: null, price: 3.25 },
          { id: 9, label: 'new', note: null, price: 1 }
        ]);
        expect(app.runtime.writeReceipts.get(operationId)).toMatchObject({
          phase: 'committed',
          command: 'ROW CHANGES',
          affectedRows: '4',
          requesterId: 'user',
          submittedDigest: prepared.digest
        });
        // One `mutation` row with each stage's head and no value.
        const log = app.sqlite
          .query('SELECT * FROM operation_logs WHERE operation_id = ?')
          .get(operationId) as Record<string, unknown>;
        const logText = JSON.stringify(log);
        expect(log['status']).toBe('success');
        expect(logText).toContain('ALTER TABLE');
        expect(logText).not.toContain("it''s");
        expect(logText).not.toContain('new');
        expect(
          await app.caller.providerMutations.editState({
            tabId: read.tab.id,
            operationId: read.operationId
          })
        ).toEqual({ editable: false, refusal: 'expired' });
        expect(events.seen).toContainEqual(
          expect.objectContaining({
            type: 'providerMutations:complete',
            payload: expect.objectContaining({ operationId, outcome: 'committed' })
          })
        );
        const changed = events.seen.find((event) => event.type === 'providerData:changed');
        // A ClickHouse write can reach any database of the connection: the event names none.
        expect(changed?.payload).toMatchObject({ operationId });
        expect((changed?.payload as { database?: unknown } | undefined)?.database).toBeUndefined();
        // The same operation answers its own run and writes nothing again; another is refused.
        expect(await apply(read, prepared, operationId)).toMatchObject({ status: 'success' });
        expect(await rowsOf(server, name)).toHaveLength(3);
        expect(appCode(await rejection(apply(read, prepared)))).toBe('MUTATION_CONSUMED');
      }, 60_000);

      it('an edit of a later window changes its own row, and no row of the first window', async () => {
        const name = await fresh(server, 'items', 'window');
        const read = await readOf(await profile(server), `SELECT * FROM ${name} ORDER BY id`, 1);
        expect(read.state.editable && read.state.rowTokens).toHaveLength(2);
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { [read.column('label')]: value('window') } }
        ]);
        expect(await apply(read, prepared)).toMatchObject({ status: 'success' });
        // Only the window's first row, the second of the table, changed.
        const rows = (await rowsOf(server, name, 'id, label')) as { id: unknown; label: string }[];
        expect(rows.map((row) => [String(row.id), row.label])).toEqual([
          ['1', 'a'],
          ['2', 'window'],
          ['3', 'c']
        ]);
      });

      it('a row another session changed after the review is ROW_CONFLICT, and nothing is written', async () => {
        const name = await fresh(server, 'items', 'conflict');
        const read = await readOf(await profile(server), `SELECT * FROM ${name} ORDER BY id`);
        const prepared = await prepare(read, ([first, second]): PgRowChange[] => [
          { kind: 'delete', rowToken: second! },
          { kind: 'update', rowToken: first!, values: { [read.column('label')]: value('mine') } }
        ]);
        await asAdmin(
          server,
          `ALTER TABLE ${DB}.${name} UPDATE label = 'theirs' WHERE id = 1 SETTINGS mutations_sync = 2`
        );
        const operationId = nextId();
        const answer = await apply(read, prepared, operationId);
        expect(answer).toMatchObject({
          status: 'error',
          result: { writeOutcome: 'rolled-back', error: { code: 'ROW_CONFLICT' } }
        });
        expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('rolled-back');
        expect((await rowsOf(server, name)).map((row) => row.label)).toEqual(['theirs', 'b', 'c']);
      }, 60_000);

      it('a key another row took after the review is ROW_CONFLICT', async () => {
        const name = await fresh(server, 'items', 'doubled');
        const read = await readOf(await profile(server), `SELECT * FROM ${name} ORDER BY id`);
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { [read.column('label')]: value('mine') } }
        ]);
        await asAdmin(server, `INSERT INTO ${DB}.${name} VALUES (1, 'twin', NULL, 0, 'new')`);
        const answer = await apply(read, prepared);
        expect(answer.result.error?.code).toBe('ROW_CONFLICT');
        expect((await rowsOf(server, name)).filter((row) => row.label === 'mine')).toEqual([]);
      }, 60_000);

      it('a table changed after the review is SCHEMA_CHANGED, at prepare and at apply', async () => {
        const name = await fresh(server, 'items', 'schema');
        const id = await profile(server);
        const read = await readOf(id, `SELECT * FROM ${name} ORDER BY id`);
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { [read.column('label')]: value('mine') } }
        ]);
        await asAdmin(server, `ALTER TABLE ${DB}.${name} ADD COLUMN extra UInt8`);
        const answer = await apply(read, prepared);
        expect(answer.result.error?.code).toBe('SCHEMA_CHANGED');
        const again = await readOf(id, `SELECT id, label FROM ${name} ORDER BY id`);
        await asAdmin(server, `ALTER TABLE ${DB}.${name} DROP COLUMN extra`);
        const refused = await rejection(
          prepare(again, ([first]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { [again.column('label')]: value('x') } }
          ])
        );
        expect(appCode(refused)).toBe('SCHEMA_CHANGED');
      }, 60_000);

      it('a lightweight DELETE the server refuses on a table with a projection is rolled back with its text', async () => {
        const name = await fresh(server, 'projected', 'projected');
        const read = await readOf(await profile(server), `SELECT * FROM ${name} ORDER BY id`);
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'delete', rowToken: first! }
        ]);
        const answer = await apply(read, prepared);
        // The server refuses before it starts, so nothing changed.
        expect(answer.result.writeOutcome).toBe('rolled-back');
        expect(answer.result.error?.serverCode).toBeGreaterThan(0);
        expect(await rowsOf(server, name, 'id, label')).toHaveLength(3);
      }, 60_000);

      it('a ReplacingMergeTree takes an update of a column that is not its version', async () => {
        const name = await fresh(server, 'replacing', 'replacing');
        const read = await readOf(await profile(server), `SELECT * FROM ${name} ORDER BY id`);
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { [read.column('label')]: value('z') } }
        ]);
        const answer = await apply(read, prepared);
        expect(answer.result.writeOutcome).toBe('committed');
        expect((await rowsOf(server, name, 'id, label'))[0]).toEqual({ id: 1, label: 'z' });
      }, 60_000);

      it('a write-protected profile applies only with the confirm', async () => {
        const name = await fresh(server, 'items', 'protected');
        const read = await readOf(
          await profile(server, { writeProtection: true }),
          `SELECT * FROM ${name} ORDER BY id`
        );
        const changes = ([first]: string[]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { [read.column('label')]: value('ok') } }
        ];
        const prepared = await prepare(read, changes);
        expect(prepared.writeProtected).toBe(true);
        const refused = await rejection(apply(read, prepared));
        expect((refused as { code?: string }).code).toBe('FORBIDDEN');
        const again = await prepare(read, changes);
        const answer = await apply(read, again, nextId(), { confirmed: true });
        expect(answer.result.writeOutcome).toBe('committed');
      }, 60_000);

      it('after a restart the operation answers its receipt, with no replay', async () => {
        const name = await fresh(server, 'items', 'restart');
        const read = await readOf(await profile(server), `SELECT * FROM ${name} ORDER BY id`);
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          { kind: 'update', rowToken: first!, values: { [read.column('label')]: value('once') } }
        ]);
        const operationId = nextId();
        expect((await apply(read, prepared, operationId)).status).toBe('success');
        const restarted = await createTestApp('ch-apply-restart', { storePath: app.dbPath });
        try {
          const again = await apply(read, prepared, operationId, { on: restarted });
          expect(again).toMatchObject({ operationId, status: 'success' });
          expect(appCode(await rejection(apply(read, prepared, nextId(), { on: restarted })))).toBe(
            'PREVIEW_EXPIRED'
          );
          expect((await rowsOf(server, name))[0]).toMatchObject({ id: 1, label: 'once' });
        } finally {
          await restarted.cleanup();
        }
      }, 60_000);

      it('each literal round trips: the text written reads back the same', async () => {
        const name = await fresh(server, 'items', 'literals');
        const read = await readOf(await profile(server), `SELECT * FROM ${name} ORDER BY id`);
        const text = "quote ' back \\ nl \n tab \t end */ --";
        const prepared = await prepare(read, ([first]): PgRowChange[] => [
          {
            kind: 'update',
            rowToken: first!,
            values: { [read.column('label')]: value(text), [read.column('status')]: value('old') }
          }
        ]);
        const answer = await apply(read, prepared);
        expect(answer.result.writeOutcome).toBe('committed');
        expect((await rowsOf(server, name, 'id, label, status'))[0]).toEqual({
          id: 1,
          label: text,
          status: 'old'
        });
      }, 60_000);
    });
  }
});

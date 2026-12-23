import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { PgEditValue, PgRowChange } from '@shared/providers/postgresql/postgresqlEdit';
import { NOT_SEEN_DETAIL } from '@sidecar/providers/clickhouse/writes/clickhouseMutationStatus';
import { MUTATION_GOES_ON_TEXT } from '@sidecar/providers/clickhouse/writes/clickhouseWrites';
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
 * The statuses of a ClickHouse grid apply over the fixture: a value the server writes in its own
 * form reads back as applied, a DELETE with the old value of each cell deletes its row on every
 * type, and a mutation whose wait ended before it ran is "not seen yet", not "not applied", and
 * applies later. The admin user makes the suite's database and tables and queues the slow
 * mutations; the writer user runs every case.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('mutstatus');
const DB = suite.name;
let operations = 0;
const nextId = () => `ch-status-${RUN}-${++operations}`;
const value = (text: string): PgEditValue => ({ kind: 'value', text });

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

/** Every type a cell guard or a values read must write as the read does. */
const TYPES = `(
  id UInt32, ts DateTime64(3, 'UTC'), dt DateTime, u UUID, ip IPv6, ip4 IPv4, fs FixedString(8),
  price Decimal(9, 2), f Float32, b Bool, d Date, e Enum8('x' = 1, 'y' = 2),
  lc LowCardinality(String), n Nullable(String)
) ENGINE = MergeTree ORDER BY id`;

const typeRow = (id: number) =>
  `(${id}, '2020-01-01 00:00:00.125', '2020-01-01 10:00:00', '00000000-0000-0000-0000-00000000000${id}', '::1', '10.0.0.${id}', 'abc', ${id}.50, 0.1, true, '2020-01-01', 'x', 'lc', ${id === 1 ? 'NULL' : "'n'"})`;

let app: TestApp;

describe.skipIf(!up)('the statuses of a ClickHouse grid apply', () => {
  beforeAll(() => suite.create());
  afterAll(() => suite.drop());
  beforeEach(async () => {
    app = await createTestApp(`ch-status-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => app.cleanup());

  async function profile(server: ChFixtureServer, queryTimeoutMs = 30_000) {
    const login = CH_FIXTURE_USERS.writer;
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-status-${Math.random().toString(36).slice(2, 8)}`,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host,
          port: CH_SERVERS[server].port,
          database: DB,
          username: login.user,
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs,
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

  async function readOf(connectionId: string, sql: string) {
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
      operationId
    });
    const state = await app.caller.providerMutations.editState({ tabId: tab.id, operationId });
    if (!state.editable) throw new Error(`refused: ${state.refusal}`);
    const column = (name: string) => state.columns.find((c) => c.name === name)?.columnId ?? '';
    const field = (name: string) => state.insert.fields.find((f) => f.name === name)?.fieldId ?? '';
    return { tab, operationId, state, column, field };
  }

  type Read = Awaited<ReturnType<typeof readOf>>;

  async function applyOf(read: Read, changes: (tokens: string[]) => PgRowChange[]) {
    const prepared = await app.caller.providerMutations.prepare({
      tabId: read.tab.id,
      operationId: read.operationId,
      snapshotId: read.state.editable ? read.state.snapshotId : '',
      changes: changes(read.state.editable ? read.state.rowTokens : [])
    });
    return () =>
      app.caller.providerMutations.applyBatch({
        tabId: read.tab.id,
        previewId: prepared.previewId,
        expectedDigest: prepared.digest,
        operationId: nextId()
      });
  }

  async function fresh(server: ChFixtureServer, label: string, ddl: string, rows: string) {
    const name = `si12rv_${RUN}_${label}_${server}`;
    await asAdmin(server, `CREATE TABLE ${DB}.${name} ${ddl}`);
    await asAdmin(server, `INSERT INTO ${DB}.${name} VALUES ${rows}`);
    return name;
  }

  for (const server of CH_SERVER_NAMES) {
    describe(server, () => {
      it('values the server writes in its own form read back as applied, and a guarded DELETE deletes on every type', async () => {
        const rows = [1, 2, 3, 4, 5, 6, 7].map(typeRow).join(', ');
        const name = await fresh(server, 'types', TYPES, rows);
        const read = await readOf(await profile(server), `SELECT * FROM ${name} ORDER BY id`);
        const set = (token: string, column: string, text: string): PgRowChange => ({
          kind: 'update',
          rowToken: token,
          values: { [read.column(column)]: value(text) }
        });
        // The server refuses an IPv4 with a leading zero, so prepare refuses it first.
        const refused = await rejection(
          applyOf(read, (tokens) => [set(tokens[3]!, 'ip4', '010.0.0.1')])
        );
        expect((refused as Error).message).toBe('ip4 needs an IPv4 address.');
        const apply = await applyOf(read, (tokens) => [
          // A DateTime64(3) with no fraction, an upper-case UUID, an IPv6 not compressed, a
          // FixedString shorter than its size, a Decimal short of its scale.
          set(tokens[0]!, 'ts', '2026-10-25 14:30:00'),
          set(tokens[1]!, 'u', 'ABCDEF01-0000-0000-0000-000000000002'),
          set(tokens[2]!, 'ip', '2001:DB8:0:0::1'),
          set(tokens[3]!, 'ip4', '10.0.0.44'),
          set(tokens[4]!, 'fs', 'ab'),
          set(tokens[5]!, 'price', '9.9'),
          // The DELETE names the old text of every cell of row 7.
          { kind: 'delete', rowToken: tokens[6]! },
          {
            kind: 'insert',
            draftId: 'd1',
            values: {
              [read.field('id')]: value('8'),
              [read.field('ts')]: value('2026-10-25 14:30:00.5'),
              [read.field('dt')]: value('2026-10-25 14:30:00'),
              [read.field('u')]: value('ABCDEF01-0000-0000-0000-000000000008'),
              [read.field('ip')]: value('2001:DB8:0:0:0:0:0:8'),
              [read.field('ip4')]: value('10.0.0.8'),
              [read.field('fs')]: value('x'),
              [read.field('price')]: value('1'),
              [read.field('f')]: value('0.10'),
              [read.field('b')]: value('1'),
              [read.field('d')]: value('2026-10-25'),
              [read.field('e')]: value('y'),
              [read.field('lc')]: value('new')
            }
          }
        ]);
        const answer = await apply();
        expect(answer.result.changes?.filter((c) => c.status !== 'applied')).toEqual([]);
        expect(answer).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '8' }
        });
        const stored = await asAdmin(
          server,
          `SELECT id, ts, u, ip, ip4, fs = toFixedString('ab', 8), toString(price) FROM ${DB}.${name} ORDER BY id FORMAT TSV`
        );
        expect(stored.split('\n')).toEqual([
          '1\t2026-10-25 14:30:00.000\t00000000-0000-0000-0000-000000000001\t::1\t10.0.0.1\t0\t1.5',
          '2\t2020-01-01 00:00:00.125\tabcdef01-0000-0000-0000-000000000002\t::1\t10.0.0.2\t0\t2.5',
          '3\t2020-01-01 00:00:00.125\t00000000-0000-0000-0000-000000000003\t2001:db8::1\t10.0.0.3\t0\t3.5',
          '4\t2020-01-01 00:00:00.125\t00000000-0000-0000-0000-000000000004\t::1\t10.0.0.44\t0\t4.5',
          '5\t2020-01-01 00:00:00.125\t00000000-0000-0000-0000-000000000005\t::1\t10.0.0.5\t1\t5.5',
          '6\t2020-01-01 00:00:00.125\t00000000-0000-0000-0000-000000000006\t::1\t10.0.0.6\t0\t9.9',
          '8\t2026-10-25 14:30:00.500\tabcdef01-0000-0000-0000-000000000008\t2001:db8::8\t10.0.0.8\t0\t1'
        ]);
      }, 60_000);

      it('a DELETE skips a row another session changed after the check', async () => {
        const name = await fresh(server, 'guard', TYPES, [1, 2].map(typeRow).join(', '));
        const read = await readOf(await profile(server), `SELECT * FROM ${name} ORDER BY id`);
        const apply = await applyOf(read, (tokens) => [{ kind: 'delete', rowToken: tokens[0]! }]);
        // Another session's change waits behind a slow mutation: the check still reads the old
        // row, and the change lands between the check and the DELETE.
        await asAdmin(
          server,
          `ALTER TABLE ${DB}.${name} UPDATE lc = lc WHERE sleepEachRow(0.9) = 0 SETTINGS mutations_sync = 0`
        );
        await asAdmin(
          server,
          `ALTER TABLE ${DB}.${name} UPDATE lc = 'theirs' WHERE id = 1 SETTINGS mutations_sync = 0`
        );
        const answer = await apply();
        expect(answer.result.changes).toEqual([
          {
            changeIndex: 0,
            kind: 'delete',
            status: 'not-applied',
            detail: 'The row is still in the table.'
          }
        ]);
        expect(
          await asAdmin(server, `SELECT id, lc FROM ${DB}.${name} ORDER BY id FORMAT TSV`)
        ).toBe('1\ttheirs\n2\tlc');
      }, 60_000);

      it('a mutation whose wait ended is not seen yet, says it can go on, and applies later', async () => {
        const name = await fresh(
          server,
          'slow',
          '(id UInt32, label String) ENGINE = MergeTree ORDER BY id',
          `(1, 'a'), (2, 'b'), (3, 'c')`
        );
        const read = await readOf(await profile(server, 2000), `SELECT * FROM ${name} ORDER BY id`);
        const apply = await applyOf(read, (tokens) => [
          { kind: 'update', rowToken: tokens[1]!, values: { [read.column('label')]: value('B') } }
        ]);
        // Slow mutations the admin queues first: ours waits behind them past its time limit.
        for (let i = 0; i < 3; i++) {
          await asAdmin(
            server,
            `ALTER TABLE ${DB}.${name} UPDATE label = label WHERE sleepEachRow(0.9) = 0 SETTINGS mutations_sync = 0`
          );
        }
        const answer = await apply();
        expect(answer.status).toBe('unknown');
        expect(answer.result.changes).toEqual([
          { changeIndex: 0, kind: 'update', status: 'unknown', detail: NOT_SEEN_DETAIL }
        ]);
        // The writer may not read system.mutations, so no queued notice: the text says it.
        expect(answer.result.error?.message).toContain(MUTATION_GOES_ON_TEXT);
        for (let i = 0; i < 40; i++) {
          const left = await asAdmin(
            server,
            `SELECT count() FROM system.mutations WHERE database = '${DB}' AND table = '${name}' AND NOT is_done`
          );
          if (left === '0') break;
          await Bun.sleep(1000);
        }
        expect(await asAdmin(server, `SELECT label FROM ${DB}.${name} WHERE id = 2`)).toBe('B');
      }, 90_000);
    });
  }
});

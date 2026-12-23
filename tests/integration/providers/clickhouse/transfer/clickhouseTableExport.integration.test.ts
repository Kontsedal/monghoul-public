import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import { DICTIONARY_EXPORT_TEXT } from '@sidecar/dataTransfer/export/sqlTableExportRouter';
import { READONLY_VALUES_NOTICE } from '@sidecar/providers/clickhouse/run/clickhouseReads';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_OTHER_DATABASE,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * A ClickHouse table's export to files on the fixture: every value keeps its exact text, a view
 * exports, a dictionary is refused, a filter the server cannot parse answers before a file exists,
 * a `readonly = 1` user exports with the notice, a Stop ends the query on the server and removes
 * the file, and Export Database writes a file a table. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

let app: TestApp;
let dir: string;
beforeEach(async () => {
  app = await createTestApp(`ch-export-${Math.random().toString(36).slice(2, 8)}`);
  dir = mkdtempSync(join(tmpdir(), 'monghoul-ch-export-'));
});
afterEach(async () => {
  await app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function profile(server: ChFixtureServer, user: ChFixtureUser = 'reader'): Promise<string> {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `ch-export-${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: CH_SERVERS[server].port,
      database: CH_FIXTURE_DATABASE,
      username: CH_FIXTURE_USERS[user].user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-only'
    },
    secrets: {
      password: { action: 'set', value: CH_FIXTURE_USERS[user].password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
  return (await app.caller.providerProfiles.create({ profile: input })).id;
}

const object = (name: string, kind = 'table', database = CH_FIXTURE_DATABASE) => ({
  version: 1 as const,
  providerId: 'clickhouse' as const,
  kind,
  database,
  name
});

/** The operation's status once it settled. */
async function settled(operationId: string): Promise<string> {
  for (let i = 0; i < 600; i++) {
    const row = app.operationsModel.getAll().find((operation) => operation.id === operationId);
    if (row && row.status !== 'running') return row.status;
    await Bun.sleep(50);
  }
  throw new Error(`${operationId} did not settle`);
}

/** One query as the fixture's admin, its answer as text. */
async function adminText(server: ChFixtureServer, query: string): Promise<string> {
  const response = await fetch(`http://${host}:${CH_SERVERS[server].port}/`, {
    method: 'POST',
    headers: {
      'X-ClickHouse-User': CH_FIXTURE_USERS.admin.user,
      'X-ClickHouse-Key': CH_FIXTURE_USERS.admin.password
    },
    body: query
  });
  return (await response.text()).trim();
}

describe.skipIf(!up)('a ClickHouse table to files', () => {
  for (const server of CH_SERVER_NAMES) {
    it(`${server}: every value keeps its text in JSON, and CSV holds every row`, async () => {
      const connectionId = await profile(server);
      const json = join(dir, 'values.json');
      await app.caller.sqlExport.exportTable({
        connectionId,
        locator: object('value_types'),
        grant: app.grant(json, 'write'),
        operationId: `ch-json-${server}`,
        format: 'json'
      });
      expect(await settled(`ch-json-${server}`)).toBe('completed');
      const text = readFileSync(json, 'utf8');
      expect(text).toContain('"u64":18446744073709551615');
      expect(text).toContain(
        '"u256":115792089237316195423570985008687907853269984665640564039457584007913129639935'
      );
      expect(text).toContain('"d38":1234567890123456789012345678.0123456789');
      expect(text).toContain('"arr":[-9223372036854775808,9223372036854775807]');
      expect(text).toContain('"flag":false');
      expect(text).toContain('"n":null');
      expect(text).toContain('"f64":"inf"');
      // Bytes that are not UTF-8 keep their kind in JSON.
      expect(text).toContain('"s":{"kind":"bytes","hex":"ff00c328","originalBytes":4}');

      // CSV writes them as \x hex, and the toast says so.
      const flat = join(dir, 'values.csv');
      await app.caller.sqlExport.exportTable({
        connectionId,
        locator: object('value_types'),
        grant: app.grant(flat, 'write'),
        operationId: `ch-bytes-csv-${server}`,
        format: 'csv'
      });
      expect(await settled(`ch-bytes-csv-${server}`)).toBe('completed');
      expect(readFileSync(flat, 'utf8')).toContain('\\xff00c328');
      const toast = app.operationsModel.operations.get(`ch-bytes-csv-${server}`)?.taskInfo
        .onSuccess;
      expect(JSON.stringify(toast)).toContain('bytes that are not UTF-8 text');

      const csv = join(dir, 'events.csv');
      await app.caller.sqlExport.exportTable({
        connectionId,
        locator: object('events'),
        grant: app.grant(csv, 'write'),
        operationId: `ch-csv-${server}`,
        format: 'csv'
      });
      expect(await settled(`ch-csv-${server}`)).toBe('completed');
      const lines = readFileSync(csv, 'utf8').trimEnd().split('\n');
      expect(lines[0]).toBe('﻿event_time,user_id,kind,amount');
      expect(lines).toHaveLength(100_001);
    }, 60_000);

    it(`${server}: a view exports, a dictionary is refused, a bad filter answers first`, async () => {
      const connectionId = await profile(server);
      const view = join(dir, 'view.csv');
      await app.caller.sqlExport.exportTable({
        connectionId,
        locator: object('big_buyers', 'view'),
        grant: app.grant(view, 'write'),
        operationId: `ch-view-${server}`,
        format: 'csv',
        limit: 5
      });
      expect(await settled(`ch-view-${server}`)).toBe('completed');
      expect(readFileSync(view, 'utf8').trimEnd().split('\n').length).toBeLessThanOrEqual(6);

      expect(
        await rejection(
          app.caller.sqlExport.exportTable({
            connectionId,
            locator: object('user_names', 'dictionary'),
            grant: app.grant(join(dir, 'd.csv'), 'write'),
            operationId: `ch-dict-${server}`,
            format: 'csv'
          })
        )
      ).toMatchObject({ code: 'PRECONDITION_FAILED', message: DICTIONARY_EXPORT_TEXT });

      const bad = join(dir, 'bad.csv');
      const error = await rejection(
        app.caller.sqlExport.exportTable({
          connectionId,
          locator: object('users'),
          grant: app.grant(bad, 'write'),
          operationId: `ch-bad-${server}`,
          format: 'csv',
          filter: 'id = = 1'
        })
      );
      expect(error).toMatchObject({ code: 'BAD_REQUEST' });
      expect(error.message).toContain('Syntax error');
      expect(existsSync(bad)).toBe(false);
    }, 60_000);

    it(`${server}: a readonly = 1 user exports, and the toast says what is not exact`, async () => {
      const connectionId = await profile(server, 'readonly');
      const json = join(dir, 'readonly.json');
      await app.caller.sqlExport.exportTable({
        connectionId,
        locator: object('value_types'),
        grant: app.grant(json, 'write'),
        operationId: `ch-ro-${server}`,
        format: 'json'
      });
      expect(await settled(`ch-ro-${server}`)).toBe('completed');
      const toast = app.operationsModel.operations.get(`ch-ro-${server}`)?.taskInfo.onSuccess;
      expect(JSON.stringify(toast)).toContain(READONLY_VALUES_NOTICE);
      expect(readFileSync(json, 'utf8')).toContain('"u64":18446744073709551615');
    }, 60_000);

    it(`${server}: Stop ends the query on the server and removes the file`, async () => {
      const connectionId = await profile(server, 'admin');
      const file = join(dir, 'numbers.csv');
      const operationId = `ch-stop-${server}-${Math.random().toString(36).slice(2, 8)}`;
      await app.caller.sqlExport.exportTable({
        connectionId,
        locator: object('numbers', 'table', 'system'),
        grant: app.grant(file, 'write'),
        operationId,
        format: 'csv'
      });
      // The rows go to a part file, which takes the chosen name only when it is whole.
      const written = () => readdirSync(dir).filter((name) => name.startsWith('numbers.csv'));
      for (let i = 0; i < 200 && written().length === 0; i++) await Bun.sleep(25);
      expect(written()).toEqual([expect.stringMatching(/\.part$/)]);
      await Bun.sleep(300);
      app.operationsModel.stop(operationId);
      expect(await settled(operationId)).toBe('cancelled');
      for (let i = 0; i < 100 && written().length > 0; i++) await Bun.sleep(50);
      expect(written()).toEqual([]);
      let running = '1';
      for (let i = 0; i < 40 && running !== '0'; i++) {
        running = await adminText(
          server,
          `SELECT count() FROM system.processes WHERE query_id = '${operationId}'`
        );
        if (running !== '0') await Bun.sleep(100);
      }
      expect(running).toBe('0');
    }, 60_000);

    it(`${server}: the reader stops at its byte budget and at its deadline`, async () => {
      const reader = app.runtime.sqlTableReaders.find((r) => r.providerId === 'clickhouse')!;
      const connectionId = await profile(server);
      let kept = 0;
      let bytes = 0;
      const budget = await reader.read(
        {
          connectionId,
          locator: object('events') as never,
          text: 'SELECT * FROM `monghoul_ch_test`.`events`',
          queryId: `ch-budget-${server}-${Math.random().toString(36).slice(2, 8)}`,
          deadlineAt: Date.now() + 30_000,
          signal: new AbortController().signal,
          maxBytes: 4_000
        },
        {
          columns: async () => {},
          rows: async (rows) => {
            kept += rows.length;
            for (const row of rows) {
              for (const cell of row) bytes += typeof cell === 'string' ? cell.length : 0;
            }
          }
        }
      );
      expect(budget.stoppedAtBytes).toBe(true);
      expect(kept).toBeGreaterThan(0);
      expect(bytes).toBeLessThanOrEqual(4_000);

      // An endless read past its deadline ends on the server, for every user.
      const admin = await profile(server, 'admin');
      const queryId = `ch-deadline-${server}-${Math.random().toString(36).slice(2, 8)}`;
      const late = await rejection(
        reader.read(
          {
            connectionId: admin,
            locator: object('numbers', 'table', 'system') as never,
            text: 'SELECT * FROM `system`.`numbers`',
            queryId,
            deadlineAt: Date.now() + 800,
            signal: new AbortController().signal
          },
          { columns: async () => {}, rows: async () => {} }
        )
      );
      expect(late.message).toBe('The read passed its time limit.');
      let running = '1';
      for (let i = 0; i < 40 && running !== '0'; i++) {
        running = await adminText(
          server,
          `SELECT count() FROM system.processes WHERE query_id = '${queryId}'`
        );
        if (running !== '0') await Bun.sleep(100);
      }
      expect(running).toBe('0');
    }, 60_000);

    it(`${server}: Export Database writes one file a table`, async () => {
      const connectionId = await profile(server);
      expect(
        await app.caller.sqlExport.listTables({ connectionId, database: CH_OTHER_DATABASE })
      ).toEqual({ tables: [{ schema: null, name: 'notes', kind: 'table' }], capped: false });
      const folder = mkdtempSync(join(dir, 'db-'));
      await app.caller.sqlExport.exportDatabase({
        connectionId,
        database: CH_OTHER_DATABASE,
        grant: app.grant(folder, 'directory'),
        operationId: `ch-db-${server}`,
        format: 'csv'
      });
      expect(await settled(`ch-db-${server}`)).toBe('completed');
      expect(readFileSync(join(folder, 'notes.csv'), 'utf8')).toContain('1,a note');
    }, 60_000);
  }
});

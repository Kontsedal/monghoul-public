import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { filterCondition, filterParameter } from '@shared/providers/sql/sqlFilterLiteral';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { clickhouseIdentifier } from '../../../../../src/renderer/editor/sql/sqlCompletion';
import {
  applyEdits,
  CROSSED_ALIAS_TEXT,
  planFilter,
  planSort
} from '../../../../../src/renderer/editor/sql/sqlFilterEdit';

/**
 * Click-to-filter on the ClickHouse fixture: for every value of `value_types` the new statement
 * runs on both servers and keeps the row it came from, so each literal equals its value on the
 * server. A value the literal rules refuse says why. In parameter mode the value goes as `{v:Type}`
 * and filters back the same. Read-only.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
let operations = 0;

let app: TestApp;
let profileId: string | undefined;
beforeEach(async () => {
  app = await createTestApp(`ch-filter-${Math.random().toString(36).slice(2, 8)}`);
  profileId = undefined;
});
afterEach(() => app.cleanup());

async function read(
  server: ChFixtureServer,
  text: string,
  parameters: SqlRequest['parameters'] = []
): Promise<SqlResult> {
  const credentials = CH_FIXTURE_USERS.reader;
  if (profileId === undefined) {
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-filter-${server}`,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host,
          port: CH_SERVERS[server].port,
          database: CH_FIXTURE_DATABASE,
          username: credentials.user,
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-only'
        },
        secrets: {
          password: { action: 'set', value: credentials.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    });
    profileId = id;
  }
  const tab = await app.caller.providerTabs.create({
    connectionId: profileId,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: CH_FIXTURE_DATABASE,
      schema: null,
      text,
      parameters
    }
  });
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: `ch-filter-${crypto.randomUUID().slice(0, 8)}-${++operations}`
  });
  return answer.result as SqlResult;
}

const BASE = 'SELECT * FROM value_types ORDER BY id';

for (const server of CH_SERVER_NAMES) {
  describe.skipIf(!up)(`click-to-filter on ClickHouse ${server}`, () => {
    it('every value filters back to its own row, or says why it cannot', async () => {
      const result = await read(server, BASE);
      const table = tabularOf(result);
      if (!table) throw new Error(JSON.stringify(result.error));
      const columns = [...table.columns].sort((a, b) => a.ordinal - b.ordinal);
      const names = columns.map((c) => c.name);
      const idAt = columns.find((c) => c.name === 'id')?.ordinal ?? 0;
      const refused = new Set<string>();
      for (const column of columns) {
        for (const row of table.rows) {
          const cell = row[column.ordinal] ?? null;
          const condition = filterCondition(cell, column, 'filter', 'clickhouse');
          if (!condition.ok) {
            refused.add(column.name);
            continue;
          }
          const plan = planFilter(
            BASE,
            'clickhouse',
            { name: column.name, ordinal: columns.indexOf(column) },
            names,
            clickhouseIdentifier,
            condition.condition
          );
          if (!plan.ok) throw new Error(`${column.name}: ${plan.reason}`);
          const text = applyEdits(BASE, plan.edits);
          const filtered = await read(server, text);
          const rows = tabularOf(filtered)?.rows;
          expect({ text, error: filtered.error?.message }).toEqual({ text, error: undefined });
          expect({ text, ids: rows?.map((r) => r[idAt]) }).toEqual({
            text,
            ids: expect.arrayContaining([row[idAt]])
          });
          for (const kept of rows ?? [])
            expect({ text, cell: kept[column.ordinal] }).toEqual({ text, cell });
        }
      }
      // The complex types, NaN and infinities, and bytes shown as hex.
      for (const name of ['arr', 'tup', 'm', 'doc', 'f32', 'f64', 's', 'fs']) {
        expect({ name, refused: refused.has(name) }).toEqual({ name, refused: true });
      }
      for (const name of [
        'id',
        'i128',
        'u256',
        'd76',
        'at',
        'at64',
        'uid',
        'ip6',
        'e8',
        'lc',
        'n'
      ]) {
        expect({ name, refused: refused.has(name) }).toEqual({ name, refused: false });
      }
    }, 120_000);

    it('every value sent as a parameter filters back to its own row', async () => {
      const result = await read(server, BASE);
      const table = tabularOf(result);
      if (!table) throw new Error(JSON.stringify(result.error));
      const columns = [...table.columns].sort((a, b) => a.ordinal - b.ordinal);
      const names = columns.map((c) => c.name);
      const idAt = columns.find((c) => c.name === 'id')?.ordinal ?? 0;
      const sent = new Set<string>();
      for (const column of columns) {
        for (const row of table.rows) {
          const cell = row[column.ordinal] ?? null;
          const parameter = filterParameter(cell, column, 'filter', 'clickhouse');
          if (!parameter) continue;
          const plan = planFilter(
            BASE,
            'clickhouse',
            { name: column.name, ordinal: columns.indexOf(column) },
            names,
            clickhouseIdentifier,
            (e) => parameter.condition(e, `{v:${parameter.type}}`)
          );
          if (!plan.ok) throw new Error(`${column.name}: ${plan.reason}`);
          const text = applyEdits(BASE, plan.edits);
          const filtered = await read(server, text, [
            { name: 'v', typeOid: null, text: parameter.value }
          ]);
          sent.add(column.name);
          const rows = tabularOf(filtered)?.rows;
          expect({ text, error: filtered.error?.message }).toEqual({ text, error: undefined });
          expect({ text, ids: rows?.map((r) => r[idAt]) }).toEqual({
            text,
            ids: expect.arrayContaining([row[idAt]])
          });
          for (const kept of rows ?? [])
            expect({ text, cell: kept[column.ordinal] }).toEqual({ text, cell });
        }
      }
      // The columns the literal takes take a parameter too.
      for (const name of ['id', 'i128', 'u256', 'd76', 'at', 'at64', 'uid', 'ip6', 'e8', 'lc']) {
        expect({ name, sent: sent.has(name) }).toEqual({ name, sent: true });
      }
    }, 120_000);

    it('an aggregate goes to HAVING, which ClickHouse takes with no GROUP BY', async () => {
      const base = 'SELECT count() AS n FROM value_types';
      const plan = planFilter(
        base,
        'clickhouse',
        { name: 'n', ordinal: 0 },
        ['n'],
        clickhouseIdentifier,
        (e) => `${e} = 3`
      );
      if (!plan.ok) throw new Error(plan.reason);
      const text = applyEdits(base, plan.edits);
      expect(text).toBe('SELECT count() AS n FROM value_types HAVING n = 3');
      const result = await read(server, text);
      expect(tabularOf(result)?.rows).toEqual([['3']]);
    });
  });
}

for (const server of CH_SERVER_NAMES) {
  describe.skipIf(!up)(`filter edge cases on ClickHouse ${server}`, () => {
    const rows = async (text: string) => {
      const result = await read(server, text);
      if (result.error) throw new Error(`${text}: ${result.error.message}`);
      return tabularOf(result)?.rows ?? [];
    };
    const filter = (base: string, name: string, names: string[], value: string) => {
      const plan = planFilter(
        base,
        'clickhouse',
        { name, ordinal: names.indexOf(name) },
        names,
        clickhouseIdentifier,
        (e) => `${e} = ${value}`
      );
      if (!plan.ok) throw new Error(plan.reason);
      return applyEdits(base, plan.edits);
    };

    it('an alias that shadows a column filters the rows the result showed', async () => {
      const text = filter(
        'SELECT intDiv(number, 2) AS number FROM numbers(6)',
        'number',
        ['number'],
        '1'
      );
      expect(await rows(text)).toEqual([['1'], ['1']]);
      // Aliases that cross (`b AS a, a AS b`): the servers read them differently, so no filter.
      const crossed = planFilter(
        'SELECT b AS a, a AS b FROM (SELECT number AS a, number * 10 AS b FROM numbers(3))',
        'clickhouse',
        { name: 'b', ordinal: 1 },
        ['a', 'b'],
        clickhouseIdentifier,
        (e) => `${e} = 1`
      );
      expect(crossed).toEqual({ ok: false, reason: CROSSED_ALIAS_TEXT });
    });

    it('a sort of a UNION ALL sorts the whole set', async () => {
      const base =
        'SELECT number AS n FROM numbers(3) UNION ALL SELECT number + 10 FROM numbers(3)';
      const plan = planSort(
        base,
        'clickhouse',
        { name: 'n', ordinal: 0 },
        ['n'],
        clickhouseIdentifier,
        'DESC'
      );
      if (!plan.ok) throw new Error(plan.reason);
      expect((await rows(applyEdits(base, plan.edits))).map((r) => r[0])).toEqual([
        '12',
        '11',
        '10',
        '2',
        '1',
        '0'
      ]);
    });

    it('a filter beside a window function keeps the window values the result showed', async () => {
      const base = 'SELECT number AS a, row_number() OVER (ORDER BY number) AS r FROM numbers(3)';
      expect(await rows(filter(base, 'a', ['a', 'r'], '2'))).toEqual([['2', '3']]);
    });

    it('a time in the hour the clock repeats matches both of its instants', async () => {
      const base =
        "SELECT id, t FROM (SELECT 1 AS id, toTimeZone(toDateTime('2026-10-25 00:30:00', 'UTC'), 'Europe/Kyiv') AS t " +
        "UNION ALL SELECT 2, toTimeZone(toDateTime('2026-10-25 01:30:00', 'UTC'), 'Europe/Kyiv')) ORDER BY id";
      const shown = await read(server, base);
      const table = tabularOf(shown);
      if (!table) throw new Error(JSON.stringify(shown.error));
      const tColumn = table.columns.find((c) => c.name === 't');
      if (!tColumn) throw new Error('no t');
      // Both rows show the same text.
      expect(table.rows.map((r) => r[1])).toEqual(['2026-10-25 03:30:00', '2026-10-25 03:30:00']);
      const condition = filterCondition(
        table.rows[0]?.[1] ?? null,
        tColumn,
        'filter',
        'clickhouse'
      );
      if (!condition.ok) throw new Error(condition.reason);
      const plan = planFilter(
        base,
        'clickhouse',
        { name: 't', ordinal: 1 },
        ['id', 't'],
        clickhouseIdentifier,
        condition.condition
      );
      if (!plan.ok) throw new Error(plan.reason);
      expect((await rows(applyEdits(base, plan.edits))).map((r) => r[0])).toEqual(['1', '2']);
    });
  });
}

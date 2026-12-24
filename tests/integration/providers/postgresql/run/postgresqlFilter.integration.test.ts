import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { filterCondition, filterParameter } from '@shared/providers/sql/sqlFilterLiteral';
import type { SqlCategory } from '@shared/providers/sql/sqlResult';
import { fixtureConfig, postgresFixtureUp } from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';
import { sqlIdentifier } from '../../../../../src/renderer/editor/sql/sqlCompletion';
import { applyEdits, planFilter } from '../../../../../src/renderer/editor/sql/sqlFilterEdit';

/**
 * Click-to-filter on the PostgreSQL fixture: each value of a table of many types, read as the
 * server's text (as the result holds it), filters back to its own row on 15 and 18, also with
 * `standard_conforming_strings` off. The table lives in a schema made here and dropped after. In
 * parameter mode the value goes as `$1` and filters back the same.
 */

const up = await postgresFixtureUp();
const SCHEMA = `ud109_${Math.random().toString(36).slice(2, 8)}`;

/** A type's category and name, as the result's columns give them. */
const TYPES: Record<number, [SqlCategory, string]> = {
  23: ['integer', 'int4'],
  20: ['integer', 'int8'],
  1700: ['decimal', 'numeric'],
  700: ['float', 'float4'],
  701: ['float', 'float8'],
  16: ['boolean', 'bool'],
  25: ['text', 'text'],
  1043: ['text', 'varchar'],
  2950: ['other', 'uuid'],
  1082: ['date', 'date'],
  1114: ['timestamp', 'timestamp'],
  1184: ['timestamp', 'timestamptz'],
  1186: ['interval', 'interval'],
  3802: ['json', 'jsonb'],
  114: ['json', 'json'],
  869: ['other', 'inet'],
  1007: ['array', '_int4'],
  17: ['binary', 'bytea']
};

async function withClient<T>(server: 'pg15' | 'pg18', run: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  if (!up) return;
  for (const server of ['pg15', 'pg18'] as const) {
    await withClient(server, (client) =>
      client.query(`CREATE SCHEMA ${SCHEMA};
        CREATE TYPE ${SCHEMA}.mood AS ENUM ('ok', 'sad');
        CREATE TABLE ${SCHEMA}.v (id int PRIMARY KEY, i4 int4, i8 int8, num numeric, f4 float4,
          f8 float8, b bool, t text, vc varchar(20), u uuid, d date, ts timestamp, tz timestamptz,
          iv interval, jb jsonb, j json, ip inet, arr int[], by bytea, m ${SCHEMA}.mood);
        INSERT INTO ${SCHEMA}.v VALUES
          (1, 1, 9223372036854775807, 12.50, 0.1, 0.1, true, 'it''s', E'a\\\\b', '00000000-0000-0000-0000-00000000002a',
           '2026-10-25', '2026-10-25 10:00:00.123456', '2026-10-25 10:00:00+02', '1 day 02:03:04',
           '{"a": 1}', '{ "b" : 2 }', '192.168.0.1/24', '{1,NULL,3}', '\\x00ff', 'ok'),
          (2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
           NULL, NULL, NULL, NULL),
          (3, -5, -1, 'NaN', 'NaN', '-Infinity', false, 'é and 𝄞', 'x''y\\\\z', 'ffffffff-ffff-ffff-ffff-ffffffffffff',
           '0044-03-15 BC', 'infinity', '1970-01-01 00:00:00+00', '-3 hours', '[1, "two", null]', '[]',
           '::1', '{}', '\\x', 'sad');`)
    );
  }
});

afterAll(async () => {
  if (!up) return;
  for (const server of ['pg15', 'pg18'] as const) {
    await withClient(server, (client) => client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`));
  }
});

const BASE = () => `SELECT * FROM ${SCHEMA}.v`;

describe.skipIf(!up)('click-to-filter on PostgreSQL', () => {
  for (const server of ['pg15', 'pg18'] as const) {
    for (const scs of ['on', 'off'] as const) {
      it(`${server}, standard_conforming_strings ${scs}: every value filters back to its own row`, async () => {
        await withClient(server, async (client) => {
          await client.query(`SET standard_conforming_strings = ${scs}`);
          // The server's text of each value, as the result holds it.
          const read = await client.query({
            text: `${BASE()} ORDER BY id`,
            rowMode: 'array',
            types: { getTypeParser: () => (value: string) => value }
          });
          const columns = read.fields.map((field, ordinal) => {
            const [category, typeName] = TYPES[field.dataTypeID] ?? ['other', 'mood'];
            return { name: field.name, ordinal, category, typeName };
          });
          const names = columns.map((c) => c.name);
          for (const column of columns) {
            for (const row of read.rows as (string | null)[][]) {
              const cell = row[column.ordinal] ?? null;
              const condition = filterCondition(cell, column, 'filter', 'postgresql');
              if (!condition.ok) throw new Error(`${column.name}: ${condition.reason}`);
              const plan = planFilter(
                BASE(),
                'postgresql',
                column,
                names,
                sqlIdentifier,
                condition.condition
              );
              if (!plan.ok) throw new Error(`${column.name}: ${plan.reason}`);
              const text = applyEdits(BASE(), plan.edits);
              const found = await client.query({ text, rowMode: 'array' });
              expect({ text, ids: found.rows.map((r: unknown[]) => r[0]) }).toEqual({
                text,
                ids: expect.arrayContaining([row[0] === null ? null : Number(row[0])])
              });
            }
          }
        });
      });
    }

    it(`${server}: every value sent as $1 filters back to its own row`, async () => {
      await withClient(server, async (client) => {
        const read = await client.query({
          text: `${BASE()} ORDER BY id`,
          rowMode: 'array',
          types: { getTypeParser: () => (value: string) => value }
        });
        const columns = read.fields.map((field, ordinal) => {
          const [category, typeName] = TYPES[field.dataTypeID] ?? ['other', 'mood'];
          return { name: field.name, ordinal, category, typeName };
        });
        const names = columns.map((c) => c.name);
        let sent = 0;
        for (const column of columns) {
          for (const row of read.rows as (string | null)[][]) {
            const parameter = filterParameter(
              row[column.ordinal] ?? null,
              column,
              'filter',
              'postgresql'
            );
            if (!parameter) continue;
            const plan = planFilter(BASE(), 'postgresql', column, names, sqlIdentifier, (e) =>
              parameter.condition(e, '$1')
            );
            if (!plan.ok) throw new Error(`${column.name}: ${plan.reason}`);
            const text = applyEdits(BASE(), plan.edits);
            const found = await client.query({ text, values: [parameter.value], rowMode: 'array' });
            sent++;
            expect({ text, ids: found.rows.map((r: unknown[]) => r[0]) }).toEqual({
              text,
              ids: expect.arrayContaining([Number(row[0])])
            });
          }
        }
        // Every value but NULL takes a parameter.
        const values = (read.rows as (string | null)[][]).flat().filter((cell) => cell !== null);
        expect(sent).toBe(values.length);
      });
    });
  }
});

import { describe, expect, it } from 'bun:test';
import { RowReadDeniedError } from '@sidecar/databaseMap/sql/postgresqlMapRow';
import { checkLine, readMapRow } from '@sidecar/providers/postgresql/catalog/postgresqlMapCatalog';
import { rejection } from '@tests/helpers/rejection';
import type pg from 'pg';

/**
 * The two row reads of a PostgreSQL map: the peek reads one row by bound values, and a line's check
 * binds its row and value limits. No value is in the SQL text. A fake client keeps each query.
 */

type Query = { text: string; values: unknown[]; rowMode?: string };

function fakeClient(answer: { rows: unknown[]; fields?: unknown[] } | Error) {
  const queries: Query[] = [];
  const client = {
    query: async (config: Query) => {
      queries.push(config);
      if (answer instanceof Error) throw answer;
      return { rows: answer.rows, fields: answer.fields ?? [] };
    }
  } as unknown as pg.Client;
  return { client, queries };
}

describe('readMapRow', () => {
  it('reads at most one row, each key value bound, names quoted', async () => {
    const { client, queries } = fakeClient({
      rows: [['7', "it's"]],
      fields: [
        { name: 'id', dataTypeID: 23 },
        { name: 'name', dataTypeID: 25 }
      ]
    });
    const read = await readMapRow(client, {
      relation: { schema: 'SC Map', name: 'Order Lines' },
      columns: ['id', 'region'],
      values: ['7', "e'u"]
    });
    expect(queries).toEqual([
      expect.objectContaining({
        text: 'SELECT * FROM "SC Map"."Order Lines" WHERE "id" = $1 AND "region" = $2 LIMIT 1',
        values: ['7', "e'u"],
        rowMode: 'array'
      })
    ]);
    expect(read).toEqual({
      columns: [
        { name: 'id', category: 'integer' },
        { name: 'name', category: 'text' }
      ],
      row: ['7', "it's"]
    });
  });

  it('a refused table read is RowReadDeniedError', async () => {
    const { client } = fakeClient(Object.assign(new Error('permission denied'), { code: '42501' }));
    const error = await rejection(
      readMapRow(client, {
        relation: { schema: 's', name: 't' },
        columns: ['id'],
        values: ['1']
      })
    );
    expect(error).toBeInstanceOf(RowReadDeniedError);
  });
});

describe('checkLine', () => {
  const line = {
    source: { schema: 'sales', name: 'orders' },
    column: 'customer_id',
    target: { schema: 'sales', name: 'customers' },
    targetColumn: 'id',
    sameFamily: true
  };

  it('binds the row and value limits, reads a sample of the source, and counts', async () => {
    const { client, queries } = fakeClient({
      rows: [{ sampled: '200', present: '190', tested: '20', matched: '19' }]
    });
    expect(await checkLine(client, line, { rows: 500, values: 50 })).toEqual({
      sampled: 200,
      present: 190,
      tested: 20,
      matched: 19
    });
    const [query] = queries;
    expect(query?.values).toEqual([500, 50]);
    expect(query?.text).toContain(
      'WITH r AS MATERIALIZED (SELECT s."customer_id" AS v FROM "sales"."orders" s LIMIT $1)'
    );
    expect(query?.text).toContain('SELECT DISTINCT v FROM r WHERE v IS NOT NULL LIMIT $2');
    expect(query?.text).toContain('t."id" = d.v');
    expect(query?.text).not.toContain('d.v::text');
  });

  it('compares as text across type families, and a refused read is RowReadDeniedError', async () => {
    const { client, queries } = fakeClient({ rows: [{}] });
    expect(await checkLine(client, { ...line, sameFamily: false }, { rows: 1, values: 1 })).toEqual(
      {
        sampled: 0,
        present: 0,
        tested: 0,
        matched: 0
      }
    );
    expect(queries[0]?.text).toContain('t."id"::text = d.v::text');
    const denied = fakeClient(Object.assign(new Error('permission denied'), { code: '42501' }));
    expect(await rejection(checkLine(denied.client, line, { rows: 1, values: 1 }))).toBeInstanceOf(
      RowReadDeniedError
    );
  });
});

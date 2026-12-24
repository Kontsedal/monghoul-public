import { describe, expect, it } from 'bun:test';
import {
  indexProbeOf,
  invalidIndexes,
  invalidIndexText
} from '@sidecar/providers/postgresql/run/postgresqlIndexProbe';
import { parsePostgresStatements } from '@sidecar/providers/postgresql/statements/postgresqlParser';

/** The INVALID-index probe of a failed CONCURRENTLY command. */

async function probeOf(sql: string) {
  const outcome = await parsePostgresStatements(sql);
  if (!outcome.ok) throw new Error(outcome.message);
  return indexProbeOf(outcome.statements[0]!);
}

describe('what the probe looks up', () => {
  it('reads the table and the index of each form, quoted and qualified', async () => {
    expect(await probeOf('CREATE UNIQUE INDEX CONCURRENTLY dup_v ON s.dup (v)')).toEqual({
      table: '"s"."dup"',
      index: '"s"."dup_v"'
    });
    expect(await probeOf('CREATE INDEX CONCURRENTLY ON "Odd Table" (v)')).toEqual({
      table: '"Odd Table"',
      index: null
    });
    expect(await probeOf('DROP INDEX CONCURRENTLY IF EXISTS s.i')).toEqual({
      table: null,
      index: '"s"."i"'
    });
    expect(await probeOf('REINDEX TABLE CONCURRENTLY t')).toEqual({ table: '"t"', index: null });
    expect(await probeOf('REINDEX INDEX CONCURRENTLY s.i')).toEqual({
      table: null,
      index: '"s"."i"'
    });
    expect(await probeOf('VACUUM t')).toBeNull();
    // Only the CONCURRENTLY forms leave parts; REINDEX SCHEMA CONCURRENTLY probes its schema.
    expect(await probeOf('CREATE INDEX i ON t (c)')).toBeNull();
    expect(await probeOf('REINDEX TABLE t')).toBeNull();
    expect(await probeOf('REINDEX SCHEMA concurrently_x')).toBeNull();
    expect(await probeOf('REINDEX SCHEMA CONCURRENTLY "Sales"')).toEqual({
      table: null,
      index: null,
      schema: 'Sales'
    });
  });
});

describe('what the result says', () => {
  it('names each index with the DROP that removes it', () => {
    expect(invalidIndexText([])).toBeNull();
    expect(invalidIndexText(['s.dup_v'])).toBe(
      'INVALID index s.dup_v remains. To remove it, run: DROP INDEX CONCURRENTLY IF EXISTS s.dup_v;'
    );
    expect(invalidIndexText(['s.a_ccnew', 's.b_ccnew'])).toBe(
      'INVALID indexes s.a_ccnew, s.b_ccnew remain. To remove them, run: DROP INDEX CONCURRENTLY IF EXISTS s.a_ccnew; DROP INDEX CONCURRENTLY IF EXISTS s.b_ccnew;'
    );
  });

  it('a failed or late probe answers null and never throws', async () => {
    const failing = { query: () => Promise.reject(new Error('gone')) };
    expect(await invalidIndexes(failing as never, { table: 't', index: null })).toBeNull();
    const answering = {
      query: (_text: string, values: unknown[]) =>
        Promise.resolve({ rows: values[0] === 't' ? [{ name: 's.i' }] : [] })
    };
    expect(await invalidIndexes(answering as never, { table: 't', index: null })).toEqual(['s.i']);
  });
});

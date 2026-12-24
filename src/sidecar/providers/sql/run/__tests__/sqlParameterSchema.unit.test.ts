import { describe, expect, it } from 'bun:test';
import {
  SQL_PARAMETER_BYTES,
  SQL_PARAMETERS_BYTES,
  SQL_PARAMETERS_MAX
} from '@shared/providers/sql/sqlLimits';
import type { SqlParameter, SqlRequest } from '@shared/providers/sql/sqlRequest';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import { postgresqlRequestSchema } from '@sidecar/providers/postgresql/contract/postgresqlRequestSchema';
import { postgresqlDigestTuple, sqlSubmissionDigest } from '@sidecar/providers/run/requestDigest';
import {
  clickhouseRequestSchema,
  testSqlRequestSchema
} from '@sidecar/providers/sql/run/sqlRequestSchema';

/** The bound values of a SQL request: the schema and the digests. */

const pg = (parameters: SqlParameter[]): SqlRequest => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: 'public',
  text: 'select $1',
  parameters
});
const ch = (parameters: SqlParameter[]): SqlRequest => ({
  ...pg(parameters),
  providerId: 'clickhouse',
  schema: null,
  text: 'select {a:String}'
});
const value = (text: string | null, name?: string | null): SqlParameter =>
  name === undefined ? { typeOid: null, text } : { name, typeOid: null, text };

describe('the parameter schema', () => {
  it('takes a stored row with no names, and named PostgreSQL values', () => {
    expect(postgresqlRequestSchema.safeParse(pg([value('1'), value(null)])).success).toBe(true);
    expect(postgresqlRequestSchema.safeParse(pg([value('1', '1'), value('x', '2')])).success).toBe(
      true
    );
  });

  it('refuses a mix, a repeated name, a name that is no $n, and a NUL', () => {
    const refused = (parameters: SqlParameter[]) =>
      postgresqlRequestSchema.safeParse(pg(parameters)).success;
    expect(refused([value('1', '1'), value('2')])).toBe(false);
    expect(refused([value('1', '1'), value('2', '1')])).toBe(false);
    expect(refused([value('1', '0')])).toBe(false);
    expect(refused([value('1', 'id')])).toBe(false);
    expect(refused([value('1', '1000')])).toBe(false);
    // The plan binds no number over 100.
    expect(refused([value('1', '101')])).toBe(false);
    expect(postgresqlRequestSchema.safeParse(pg([value('1', '100')])).success).toBe(true);
    expect(refused([value('a\u0000b', '1')])).toBe(false);
  });

  it('holds the limits: entries, one value, all values', () => {
    const ok = (parameters: SqlParameter[]) =>
      postgresqlRequestSchema.safeParse(pg(parameters)).success;
    const many = (n: number) => Array.from({ length: n }, (_, i) => value('x', String(i + 1)));
    expect(ok(many(SQL_PARAMETERS_MAX))).toBe(true);
    expect(ok(many(SQL_PARAMETERS_MAX + 1))).toBe(false);
    expect(ok([value('x'.repeat(SQL_PARAMETER_BYTES), '1')])).toBe(true);
    expect(ok([value('x'.repeat(SQL_PARAMETER_BYTES + 1), '1')])).toBe(false);
    // Multi-byte text counts in UTF-8 bytes.
    expect(ok([value('é'.repeat(SQL_PARAMETER_BYTES / 2 + 1), '1')])).toBe(false);
    const quarter = 'x'.repeat(SQL_PARAMETERS_BYTES / 4);
    expect(ok([1, 2, 3, 4].map((n) => value(quarter, String(n))))).toBe(true);
    expect(ok([1, 2, 3, 4, 5].map((n) => value(quarter, String(n))))).toBe(false);
  });

  it('ClickHouse takes named values only; the test providers take none', () => {
    expect(
      clickhouseRequestSchema.safeParse(ch([value('x', 'a'), value(null, 'b_2')])).success
    ).toBe(true);
    expect(clickhouseRequestSchema.safeParse(ch([value('x')])).success).toBe(false);
    expect(clickhouseRequestSchema.safeParse(ch([value('x', '1a')])).success).toBe(false);
    expect(clickhouseRequestSchema.safeParse(ch([value('x', 'a'.repeat(129))])).success).toBe(
      false
    );
    expect(
      testSqlRequestSchema.safeParse({ ...ch([value('x', 'a')]), providerId: 'test-sql' }).success
    ).toBe(false);
  });
});

describe('the digests with named values', () => {
  const base = {
    connectionId: 'pg-1',
    configRevision: 2,
    resultLimit: 1000,
    byteLimit: 8,
    accessMode: 'read-write',
    statementClass: 'read',
    origin: 'user' as const
  };

  it('a value with no name keeps its old tuple; a name joins it', () => {
    const tuple = (parameters: SqlParameter[]) =>
      postgresqlDigestTuple({ ...base, request: pg(parameters) });
    expect(tuple([value('42')])[9]).toEqual([[null, '42']]);
    expect(tuple([value('42', '1')])[9]).toEqual([[null, '42', '1']]);
    expect(tuple([])[9]).toEqual([]);
  });

  it('the submission digest changes with a value and with its name', () => {
    const digest = (parameters: SqlParameter[]) =>
      sqlSubmissionDigest({
        connectionId: 'pg-1',
        request: pg(parameters),
        requestedResultLimit: null,
        presentation: 'table',
        tabId: 't',
        requestRevision: 1
      });
    expect(digest([value('1', '1')])).not.toBe(digest([value('2', '1')]));
    expect(digest([value('1', '1')])).not.toBe(digest([value('1')]));
  });

  it('the review digest of no values is the old one; values change it', async () => {
    const review = {
      connectionId: 'pg-1',
      configRevision: 2,
      database: 'shop',
      schema: 'public',
      text: 'delete from t where id = $1',
      resultLimit: 1000
    };
    const before = await sqlReviewDigest(review);
    expect(await sqlReviewDigest({ ...review, parameters: [] })).toBe(before);
    const one = await sqlReviewDigest({ ...review, parameters: [value('1', '1')] });
    expect(one).not.toBe(before);
    expect(await sqlReviewDigest({ ...review, parameters: [value('2', '1')] })).not.toBe(one);
  });
});

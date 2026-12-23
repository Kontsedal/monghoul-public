import { describe, expect, it } from 'bun:test';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import {
  clickhouseExecutionDigest,
  postgresqlDigestTuple,
  postgresqlExecutionDigest,
  sqliteExecutionDigest,
  sqlSubmissionDigest
} from '@sidecar/providers/run/requestDigest';

/**
 * The digests of a paged SQL window: the first window keeps every digest an older build made, and
 * a window past the first row has its own.
 */

const request = {
  providerId: 'postgresql',
  version: 1,
  kind: 'sql',
  database: 'shop',
  schema: 'public',
  text: 'SELECT * FROM orders ORDER BY id',
  parameters: []
} as unknown as SqlRequest;

const run = {
  connectionId: 'pg1',
  configRevision: 3,
  request,
  resultLimit: 1000,
  byteLimit: 8 * 1024 * 1024,
  accessMode: 'read-write',
  statementClass: 'read',
  origin: 'user' as const
};

describe('the execution digest of a window', () => {
  it('offset 0 or none is the old digest; the last slot holds a later window', () => {
    const old = postgresqlExecutionDigest(run);
    expect(postgresqlExecutionDigest({ ...run, rowOffset: 0 })).toBe(old);
    expect(postgresqlDigestTuple(run).at(-1)).toBeNull();
    expect(postgresqlDigestTuple({ ...run, rowOffset: 1000 }).at(-1)).toEqual(['page', 1000]);
    expect(postgresqlExecutionDigest({ ...run, rowOffset: 1000 })).not.toBe(old);
    expect(postgresqlExecutionDigest({ ...run, rowOffset: 1000 })).not.toBe(
      postgresqlExecutionDigest({ ...run, rowOffset: 2000 })
    );
  });

  it('ClickHouse and SQLite follow the same rule', () => {
    for (const digest of [clickhouseExecutionDigest, sqliteExecutionDigest]) {
      expect(digest({ ...run, rowOffset: 0 })).toBe(digest(run));
      expect(digest({ ...run, rowOffset: 5 })).not.toBe(digest(run));
    }
  });
});

describe('the digests of the first window are the older build ones', () => {
  it('pins both hashes, computed with requestDigest.ts as it was before paging', () => {
    expect(
      sqlSubmissionDigest({
        connectionId: 'pg1',
        request,
        requestedResultLimit: null,
        presentation: 'tab',
        tabId: 't1',
        requestRevision: 4
      })
    ).toBe('64a6dc7f51ae86d3d436991ccb0d44bb83219a85358f061c009aa2ad11b493a2');
    expect(postgresqlExecutionDigest(run)).toBe(
      '49e4e48e806eb400df73a33b5fdda20abec8c6f14243722fdbc0d0acf32eef18'
    );
  });
});

describe('the submission digest of a window', () => {
  const submission = {
    connectionId: 'pg1',
    request,
    requestedResultLimit: null,
    presentation: 'tab',
    tabId: 't1',
    requestRevision: 4
  };

  it('offset 0 or none is the old digest; a later window has its own', () => {
    const old = sqlSubmissionDigest(submission);
    expect(sqlSubmissionDigest({ ...submission, requestedOffset: 0 })).toBe(old);
    expect(sqlSubmissionDigest({ ...submission, requestedOffset: 1000 })).not.toBe(old);
  });
});

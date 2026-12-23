import { sqlWriteConfirm } from '@renderer/workspace/providers/sql/sqlWriteConfirm';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';
import { describe, expect, it } from 'vitest';

/** The confirm a SQL write's review shows, for an engine that is not PostgreSQL. */

const REVIEW: SqlWriteReview = {
  token: '11111111-1111-4111-8111-111111111111',
  expiresAt: 0,
  text: 'DROP THING x',
  command: 'DROP',
  statementClass: 'ddl',
  reasons: ['test-code-a', 'no-where'],
  writeProtected: false,
  connectionName: 'Test',
  database: 'db',
  schema: null
};

const operationsOf = (review: SqlWriteReview) => sqlWriteConfirm(review).protection?.operations;

describe('the write confirm of a test-sql review', () => {
  it('shows the review labels instead of the reason codes', () => {
    expect(operationsOf({ ...REVIEW, reasonLabels: ['Drops a thing', 'Wipes it all'] })).toEqual([
      'Drops a thing',
      'Wipes it all'
    ]);
  });

  it('with no labels sent, shows the PostgreSQL label of a known code and the code itself of an unknown one', () => {
    expect(operationsOf(REVIEW)).toEqual(['test-code-a', 'every row (no WHERE)']);
  });

  it('with no labels sent, shows the ClickHouse label of a ClickHouse code', () => {
    expect(operationsOf({ ...REVIEW, reasons: ['mutation', 'drop'] })).toEqual([
      'a mutation (ALTER UPDATE, DELETE or MATERIALIZE INDEX), which ClickHouse cannot undo',
      'DROP'
    ]);
  });

  it('with no labels and no reasons, names the command', () => {
    expect(operationsOf({ ...REVIEW, reasons: [] })).toEqual(['DROP']);
  });
});

describe('the values a write binds', () => {
  it('labels a PostgreSQL number $n and a ClickHouse name as it is; NULL stays null', () => {
    const protection = sqlWriteConfirm({
      ...REVIEW,
      parameters: [
        { name: '1', text: 'shipped' },
        { name: 'status', text: null }
      ]
    }).protection;
    expect(protection?.values).toEqual([
      { label: '$1', text: 'shipped' },
      { label: 'status', text: null }
    ]);
  });

  it('shows no values when the write binds none', () => {
    expect(sqlWriteConfirm({ ...REVIEW, parameters: [] }).protection?.values).toBeUndefined();
    expect(sqlWriteConfirm(REVIEW).protection?.values).toBeUndefined();
  });
});

describe("a script's confirm", () => {
  it('counts the statements and the writes, on a protected connection too', () => {
    const script = { ...REVIEW, command: 'SCRIPT', script: { statements: 1, writes: 1 } };
    expect(sqlWriteConfirm({ ...script, writeProtected: true })).toMatchObject({
      title: 'Write-Protected Connection',
      message:
        'This script runs 1 statement, and 1 of them write to protected scope. Run it anyway?',
      confirmLabel: 'Run All Anyway'
    });
  });
});

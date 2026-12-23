import { describe, expect, it } from 'bun:test';
import { isClickhouseMutationCommand } from '@shared/providers/clickhouse/clickhouseReviewReasons';
import { mutationTableOf } from '@sidecar/providers/clickhouse/run/clickhouseExecutor';
import { classifyClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseClassify';
import { lexClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseTokens';

/**
 * The skip index forms the ClickHouse classifier takes: ADD INDEX as a plain DDL, MATERIALIZE
 * INDEX alone as a mutation, and the forms that stay refused.
 */

function classify(sql: string) {
  const lexed = lexClickhouse(sql);
  if (!lexed.ok) throw new Error('lex error');
  return classifyClickhouse(lexed.tokens);
}

function row(sql: string): string {
  const c = classify(sql);
  if (!c.allowed) return `refused ${c.reasonCode ?? ''}`.trim();
  return [c.command, c.statementClass, ...(c.reviewReasons ?? [])].join(' ');
}

describe('ClickHouse index statements', () => {
  it('takes ADD INDEX as a DDL with no reason, alone or beside a column change', () => {
    expect(row('ALTER TABLE t ADD INDEX i x TYPE minmax GRANULARITY 1')).toBe('ALTER TABLE ddl');
    expect(row('ALTER TABLE db.t ADD INDEX IF NOT EXISTS i (a, b) TYPE set(10)')).toBe(
      'ALTER TABLE ddl'
    );
    expect(row('ALTER TABLE t ADD INDEX i x TYPE minmax, ADD COLUMN c String')).toBe(
      'ALTER TABLE ddl'
    );
    expect(row('ALTER TABLE t ADD INDEX i x TYPE minmax, DROP COLUMN c')).toBe(
      'ALTER TABLE ddl drop-column'
    );
  });

  it('takes MATERIALIZE INDEX alone as a mutation', () => {
    expect(row('ALTER TABLE `db`.`t` MATERIALIZE INDEX `i`')).toBe(
      'ALTER TABLE MATERIALIZE INDEX dml mutation'
    );
    expect(row('ALTER TABLE t MATERIALIZE INDEX i, ADD COLUMN c String')).toBe(
      'refused unlisted-alter'
    );
    expect(row('ALTER TABLE t ADD COLUMN c String, MATERIALIZE INDEX i')).toBe(
      'refused unlisted-alter'
    );
  });

  it('keeps DROP INDEX, CLEAR INDEX, CREATE INDEX and ON CLUSTER refused', () => {
    expect(row('ALTER TABLE t DROP INDEX i')).toBe('refused unlisted-alter');
    expect(row('ALTER TABLE t CLEAR INDEX i')).toBe('refused unlisted-alter');
    expect(row('CREATE INDEX i ON t (x) TYPE minmax')).toBe('refused unlisted-statement');
    expect(row('ALTER TABLE t ON CLUSTER c ADD INDEX i x TYPE minmax')).toBe('refused on-cluster');
  });

  it('names the table of a MATERIALIZE INDEX for the check of system.mutations', () => {
    expect(isClickhouseMutationCommand('ALTER TABLE MATERIALIZE INDEX')).toBe(true);
    expect(isClickhouseMutationCommand('ALTER TABLE')).toBe(false);
    expect(
      mutationTableOf(
        'ALTER TABLE MATERIALIZE INDEX',
        'ALTER TABLE `db`.`t` MATERIALIZE INDEX `i`',
        'x'
      )
    ).toEqual({ database: 'db', table: 't' });
  });
});

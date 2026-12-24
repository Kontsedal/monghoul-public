import { DetailsHeader } from '@renderer/features/modals/catalog/postgresqlDetailsModal/sections';
import type { PostgresqlRelationDescription } from '@shared/providers/postgresql/postgresqlDescription';
import { cleanup, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * The details header of a relation shows the catalog's row estimate and the size: "about N rows",
 * the total bytes and the index bytes, and nothing it does not know.
 */

const relation = (stats?: PostgresqlRelationDescription['stats']) =>
  ({
    providerId: 'postgresql',
    kind: 'table',
    persistence: 'permanent',
    partitioned: false,
    partitionOf: null,
    inherits: [],
    columns: [],
    canDelete: true,
    primaryKey: null,
    uniqueKeys: [],
    indexes: [],
    constraints: [],
    foreignKeys: [],
    definition: null,
    populated: null,
    ...(stats ? { stats } : {})
  }) as unknown as PostgresqlRelationDescription;

const header = (described: PostgresqlRelationDescription) => {
  cleanup();
  render(<DetailsHeader name="orders" kind="table" kindLabel="Table" described={described} />);
  return screen.getByTestId('postgresql-details-header');
};

describe('the relation header', () => {
  it('shows about N rows, the size and the index size', () => {
    const shown = header(
      relation({ estimatedRows: 1200, totalBytes: 3_500_000, indexBytes: 1_100_000 })
    );
    expect(shown).toHaveTextContent(/about 1.200 rows/);
    expect(shown).toHaveTextContent(/·3(\.\d)? MB/);
    expect(shown).toHaveTextContent(/indexes 1(\.\d)? MB/);
  });

  it('a table not analyzed yet has no row estimate; a view has no size; an old description has neither', () => {
    const fresh = header(relation({ estimatedRows: null, totalBytes: 8192, indexBytes: 0 }));
    expect(fresh).not.toHaveTextContent(/rows/);
    expect(fresh).not.toHaveTextContent(/indexes/);
    expect(fresh).toHaveTextContent(/KB/);
    const view = header(relation({ estimatedRows: null, totalBytes: null, indexBytes: null }));
    expect(view).not.toHaveTextContent(/B\b/);
    const old = header(relation());
    expect(old).not.toHaveTextContent(/about/);
  });
});

describe('the summary line and the badges of each kind', () => {
  const summaryOf = (described: Record<string, unknown>) =>
    header({ providerId: 'postgresql', ...described } as unknown as PostgresqlRelationDescription)
      .textContent;

  it('one row is "about 1 row"', () => {
    expect(
      header(relation({ estimatedRows: 1, totalBytes: null, indexBytes: null })).textContent
    ).toMatch(/about 1 row(?!s)/);
  });

  it('a sequence names its type, and says when it cycles', () => {
    expect(summaryOf({ kind: 'sequence', dataType: 'bigint', cycle: true })).toMatch(
      /bigint·cycles/
    );
    expect(summaryOf({ kind: 'sequence', dataType: 'integer', cycle: false })).not.toMatch(
      /cycles/
    );
  });

  it('a function names its language and volatility; a procedure its language only', () => {
    expect(summaryOf({ kind: 'function', language: 'plpgsql', volatility: 'stable' })).toMatch(
      /plpgsql·stable/
    );
    const procedure = summaryOf({ kind: 'procedure', language: 'sql', volatility: 'volatile' });
    expect(procedure).toMatch(/sql/);
    expect(procedure).not.toMatch(/volatile/);
  });

  it('a type counts its labels or fields, and a domain names its base type', () => {
    expect(summaryOf({ kind: 'type', typeKind: 'enum', labels: ['a', 'b', 'c'] })).toMatch(
      /3 labels/
    );
    expect(summaryOf({ kind: 'type', typeKind: 'composite', fields: [{ name: 'x' }] })).toMatch(
      /1 field(?!s)/
    );
    expect(summaryOf({ kind: 'type', typeKind: 'domain', baseType: 'text' })).toMatch(
      /domain over text/
    );
  });

  it('badges say what differs from a plain table: temporary, and a view not populated', () => {
    const temporary = header({
      ...relation(),
      persistence: 'temporary'
    } as PostgresqlRelationDescription);
    expect(temporary).toHaveTextContent('temporary');
    const matview = header({
      ...relation(),
      kind: 'materialized-view',
      populated: false
    } as unknown as PostgresqlRelationDescription);
    expect(matview).toHaveTextContent('not populated');
    expect(header(relation())).not.toHaveTextContent(/permanent|not populated|partition/);
  });
});

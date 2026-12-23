import {
  DetailsHeader,
  DetailsSections,
  RelationDefinition
} from '@renderer/features/modals/catalog/postgresqlDetailsModal/sections';
import type { PostgresqlResourceDescription } from '@shared/providers/postgresql/postgresqlDescription';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * The details modal's sections as drawn: a sequence shows each setting under its own label, and a
 * definition that was cut says so.
 */

const SEQUENCE = {
  providerId: 'postgresql',
  locator: {
    version: 1,
    providerId: 'postgresql',
    kind: 'sequence',
    database: 'shop',
    schema: 'sales',
    name: 'ids'
  },
  kind: 'sequence',
  observedAt: 1,
  dataType: 'bigint',
  start: '10',
  increment: '5',
  min: '1',
  max: '9223372036854775807',
  cache: '20',
  cycle: true
} as PostgresqlResourceDescription;

const ROUTINE = {
  providerId: 'postgresql',
  locator: {
    version: 1,
    providerId: 'postgresql',
    kind: 'function',
    database: 'shop',
    schema: 'sales',
    name: 'area',
    inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
  },
  kind: 'function',
  observedAt: 1,
  signature: 'integer',
  arguments: 'side integer',
  result: 'integer',
  language: 'sql',
  volatility: 'immutable',
  securityDefiner: false,
  strict: true,
  definition: { state: 'available', text: 'SELECT side * side', truncated: true }
} as PostgresqlResourceDescription;

/** The value drawn beside a label in the facts list. */
function factOf(label: string): string | null {
  const term = screen.getByText(label);
  return term.nextElementSibling?.textContent ?? null;
}

describe('the details sections', () => {
  it('a sequence shows each setting under its own label, with its exact digits', () => {
    render(<DetailsSections described={SEQUENCE} />);
    expect(factOf('Start')).toBe('10');
    expect(factOf('Increment')).toBe('5');
    expect(factOf('Minimum')).toBe('1');
    expect(factOf('Maximum')).toBe('9223372036854775807');
    expect(factOf('Cache')).toBe('20');
    expect(factOf('Cycle')).toBe('Yes');
  });

  it('a cut definition says so; a whole one does not', () => {
    const { unmount } = render(<DetailsSections described={ROUTINE} />);
    expect(screen.getByText('SELECT side * side')).toBeInTheDocument();
    expect(screen.getByText(/longer than 1 MiB/)).toBeInTheDocument();
    expect(factOf('Returns')).toBe('integer');
    unmount();
    render(
      <DetailsSections
        described={
          {
            ...ROUTINE,
            definition: { state: 'available', text: 'SELECT 1', truncated: false }
          } as PostgresqlResourceDescription
        }
      />
    );
    expect(screen.queryByText(/longer than 1 MiB/)).toBeNull();
  });

  it('a table shows its columns, keys, indexes, constraints and foreign keys', () => {
    const table = {
      providerId: 'postgresql',
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'table',
        database: 'shop',
        schema: 'sales',
        name: 'orders'
      },
      kind: 'table',
      observedAt: 1,
      persistence: 'unlogged',
      partitioned: true,
      partitionOf: { schema: 'sales', name: 'all_orders' },
      inherits: [{ schema: 'sales', name: 'base' }],
      columns: [
        {
          name: 'id',
          position: 1,
          type: 'bigint',
          nullable: false,
          default: null,
          identity: 'always',
          generated: null,
          privileges: { select: true, insert: true, update: false }
        },
        {
          name: 'total',
          position: 2,
          type: 'numeric(12,2)',
          nullable: true,
          default: '0',
          identity: null,
          generated: 'stored',
          privileges: { select: false, insert: false, update: false }
        }
      ],
      canDelete: true,
      primaryKey: { name: 'orders_pkey', columns: ['id'], deferrable: false },
      uniqueKeys: [
        {
          name: 'orders_code',
          columns: ['code'],
          nullable: true,
          nullsNotDistinct: true,
          deferrable: true
        }
      ],
      indexes: [
        {
          name: 'orders_total_idx',
          definition: 'CREATE INDEX orders_total_idx ON sales.orders (total)',
          unique: false,
          primary: false,
          valid: true,
          ready: true,
          partial: true,
          deferrable: false,
          nullsNotDistinct: false,
          keyColumns: ['total', null],
          includeColumns: ['id']
        }
      ],
      constraints: [
        {
          name: 'orders_total_check',
          type: 'check',
          definition: 'CHECK (total >= 0)',
          deferrable: false,
          initiallyDeferred: false,
          validated: false
        }
      ],
      foreignKeys: [
        {
          name: 'orders_customer_fk',
          columns: ['customer_id'],
          references: { schema: 'crm', name: 'customers', columns: ['id'] },
          deferrable: true
        }
      ],
      definition: null,
      populated: null,
      browse: { state: 'available', sql: 'SELECT "id" FROM "sales"."orders"', ordered: true }
    } as PostgresqlResourceDescription;
    render(<DetailsSections described={table} />);
    for (const text of ['id', 'total', 'bigint', 'numeric(12,2)', 'orders_pkey', 'orders_code']) {
      expect(screen.getAllByText(text).length, text).toBeGreaterThan(0);
    }
    expect(screen.getAllByText(/orders_total_idx/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/CHECK \(total >= 0\)/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/orders_customer_fk/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/crm\.customers/).length).toBeGreaterThan(0);
    // The marks are words in the column's Attributes, as every engine says them.
    const columns = screen.getByTestId('postgresql-details-columns');
    expect(columns).toHaveTextContent('NameTypeNullDefaultAttributes');
    expect(columns).toHaveTextContent('primary key');
    expect(columns).toHaveTextContent('not readable by this login');
    expect(columns).toHaveTextContent('bigintno');
    // The index's flags have a column head.
    expect(screen.getByTestId('postgresql-details-indexes')).toHaveTextContent('Attributes');
    expect(screen.getByTestId('postgresql-details-indexes')).toHaveTextContent(
      '(total, expression) include (id)'
    );
    expect(screen.getByTestId('postgresql-details-indexes')).toHaveTextContent('partial');
    expect(screen.getByTestId('postgresql-details-constraints')).toHaveTextContent('not validated');
  });

  it("a foreign key keeps its actions and its constraint's flags; a quoted ')' keeps the index key whole", () => {
    const table = {
      providerId: 'postgresql',
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'table',
        database: 'shop',
        schema: 's',
        name: 'child'
      },
      kind: 'table',
      observedAt: 1,
      persistence: 'permanent',
      partitioned: false,
      partitionOf: null,
      inherits: [],
      columns: [],
      canDelete: true,
      primaryKey: null,
      uniqueKeys: [],
      indexes: [
        {
          name: 'odd_idx',
          definition: 'CREATE INDEX odd_idx ON s.child USING btree ("a)b", id)',
          unique: false,
          primary: false,
          valid: true,
          ready: true,
          partial: false,
          deferrable: false,
          nullsNotDistinct: false,
          keyColumns: ['a)b', 'id'],
          includeColumns: []
        }
      ],
      constraints: [
        {
          name: 'child_parent_fk',
          type: 'foreign-key',
          definition:
            'FOREIGN KEY (parent) REFERENCES s.parent(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED NOT VALID',
          deferrable: true,
          initiallyDeferred: true,
          validated: false
        }
      ],
      foreignKeys: [
        {
          name: 'child_parent_fk',
          columns: ['parent'],
          references: { schema: 's', name: 'parent', columns: ['id'] },
          deferrable: true
        }
      ],
      definition: null,
      populated: null,
      browse: { state: 'available', sql: 'SELECT 1', ordered: true }
    } as PostgresqlResourceDescription;
    render(<DetailsSections described={table} />);
    const constraints = screen.getByTestId('postgresql-details-constraints');
    expect(constraints).toHaveTextContent('(parent) → s.parent (id) ON DELETE CASCADE');
    expect(constraints).toHaveTextContent('deferred');
    expect(constraints).toHaveTextContent('not validated');
    expect(constraints).not.toHaveTextContent('NOT VALID');
    expect(screen.getByTestId('postgresql-details-indexes')).toHaveTextContent('("a)b", id)');
  });

  it('a name with a dot or a capital is quoted, so a qualified name reads one way', () => {
    const table = {
      providerId: 'postgresql',
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'table',
        database: 'shop',
        schema: 's',
        name: 'child'
      },
      kind: 'table',
      observedAt: 1,
      persistence: 'permanent',
      partitioned: false,
      partitionOf: { schema: 'a.b', name: 'c' },
      inherits: [{ schema: 'a', name: 'b.c' }],
      columns: [],
      canDelete: true,
      primaryKey: { name: 'child_pkey', columns: ['Id'], deferrable: false },
      uniqueKeys: [],
      indexes: [],
      constraints: [],
      foreignKeys: [
        {
          name: 'child_parent_fk',
          columns: ['parent id', 'kind'],
          references: { schema: 'Sales', name: 'my.parent', columns: ['id', 'Kind'] },
          deferrable: false
        }
      ],
      definition: null,
      populated: null,
      browse: { state: 'available', sql: 'SELECT 1', ordered: true }
    } as PostgresqlResourceDescription;
    render(<DetailsSections described={table} />);
    const constraints = screen.getByTestId('postgresql-details-constraints');
    expect(constraints).toHaveTextContent('("Id")');
    expect(constraints).toHaveTextContent('("parent id", kind) → "Sales"."my.parent" (id, "Kind")');
    render(<DetailsHeader name="child" kind="table" kindLabel="Table" described={table} />);
    const header = screen.getByTestId('postgresql-details-header');
    expect(header).toHaveTextContent('partition of "a.b".c');
    expect(header).toHaveTextContent('inherits a."b.c"');
  });

  it('a view shows its definition, and each type kind its own facts', () => {
    const view = {
      providerId: 'postgresql',
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'view',
        database: 'shop',
        schema: 'sales',
        name: 'big_orders'
      },
      kind: 'view',
      observedAt: 1,
      persistence: 'permanent',
      partitioned: false,
      partitionOf: null,
      inherits: [],
      columns: [],
      canDelete: null,
      primaryKey: null,
      uniqueKeys: [],
      indexes: [],
      constraints: [],
      foreignKeys: [],
      definition: {
        state: 'available',
        text: 'SELECT * FROM orders WHERE total > 100',
        truncated: false
      },
      populated: null,
      browse: { state: 'available', sql: 'SELECT 1', ordered: false }
    } as PostgresqlResourceDescription;
    const { unmount } = render(
      <>
        <DetailsSections described={view} />
        <RelationDefinition described={view} />
      </>
    );
    // The view's query is the Definition tab's, not a section of Structure.
    expect(screen.getByText('SELECT * FROM orders WHERE total > 100')).toBeInTheDocument();
    expect(screen.getAllByTestId('postgresql-details-definition')).toHaveLength(1);
    // A view has no index or constraint section to show empty.
    expect(screen.queryByTestId('postgresql-details-indexes')).toBeNull();
    expect(screen.queryByTestId('postgresql-details-constraints')).toBeNull();
    unmount();
    const typeLocator = {
      version: 1,
      providerId: 'postgresql',
      kind: 'type',
      database: 'shop',
      schema: 'sales',
      name: 't'
    };
    for (const [described, texts] of [
      [{ typeKind: 'enum', labels: ['new', 'paid'] }, ['new', 'paid']],
      [
        {
          typeKind: 'domain',
          baseType: 'integer',
          default: '1',
          notNull: true,
          constraints: [{ name: 'positive', definition: 'CHECK (VALUE > 0)' }]
        },
        ['integer', 'positive']
      ],
      [
        { typeKind: 'composite', fields: [{ name: 'x', type: 'double precision' }] },
        ['x', 'double precision']
      ]
    ] as const) {
      const { unmount: done } = render(
        <DetailsSections
          described={
            {
              providerId: 'postgresql',
              locator: typeLocator,
              kind: 'type',
              observedAt: 1,
              ...described
            } as unknown as PostgresqlResourceDescription
          }
        />
      );
      for (const text of texts) expect(screen.getAllByText(text).length, text).toBeGreaterThan(0);
      done();
    }
  });
});

describe('the PostgreSQL columns', () => {
  it("a view's column says nothing in Null, since the catalog cannot tell", () => {
    const view = {
      providerId: 'postgresql',
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'view',
        database: 'shop',
        schema: 'sales',
        name: 'v'
      },
      kind: 'view',
      observedAt: 1,
      persistence: 'permanent',
      partitioned: false,
      partitionOf: null,
      inherits: [],
      columns: [
        {
          name: 'id',
          position: 1,
          type: 'bigint',
          nullable: true,
          default: null,
          identity: null,
          generated: null,
          privileges: { select: true, insert: false, update: false }
        }
      ],
      canDelete: null,
      primaryKey: null,
      uniqueKeys: [],
      indexes: [],
      constraints: [],
      foreignKeys: [],
      definition: null,
      populated: null,
      browse: { state: 'available', sql: 'SELECT 1', ordered: false }
    } as PostgresqlResourceDescription;
    render(<DetailsSections described={view} />);
    const columns = screen.getByTestId('postgresql-details-columns');
    expect(columns).not.toHaveTextContent('Null');
    expect(columns).not.toHaveTextContent('yes');
  });
});

describe('the flags of keys, indexes and constraints', () => {
  const index = (name: string, patch: Record<string, unknown>) => ({
    name,
    definition: `CREATE INDEX ${name} ON sales.t USING btree (a)`,
    unique: false,
    primary: false,
    valid: true,
    ready: true,
    partial: false,
    deferrable: false,
    nullsNotDistinct: false,
    keyColumns: ['a'],
    includeColumns: [],
    ...patch
  });
  const TABLE = {
    providerId: 'postgresql',
    locator: {
      version: 1,
      providerId: 'postgresql',
      kind: 'table',
      database: 'shop',
      schema: 'sales',
      name: 't'
    },
    kind: 'table',
    observedAt: 1,
    persistence: 'permanent',
    partitioned: false,
    partitionOf: null,
    inherits: [],
    columns: [],
    canDelete: true,
    primaryKey: null,
    uniqueKeys: [
      {
        name: 't_code',
        columns: ['code'],
        nullable: false,
        nullsNotDistinct: false,
        deferrable: false
      }
    ],
    indexes: [
      index('t_pkey', { primary: true, unique: true }),
      index('t_code_key', { unique: true, nullsNotDistinct: true, deferrable: true }),
      index('t_broken', { valid: false })
    ],
    constraints: [
      {
        name: 't_later',
        type: 'check',
        definition: 'CHECK (a > 0)',
        deferrable: true,
        initiallyDeferred: true,
        validated: true
      },
      {
        name: 't_soon',
        type: 'check',
        definition: 'CHECK (a < 9)',
        deferrable: true,
        initiallyDeferred: false,
        validated: true
      }
    ],
    foreignKeys: [],
    definition: null,
    populated: null
  } as unknown as PostgresqlResourceDescription;
  const rowOf = (testId: string, name: string) =>
    [...screen.getByTestId(testId).querySelectorAll('tr')].find((row) =>
      row.textContent?.includes(name)
    )?.textContent ?? '';

  it('an index says primary or unique once, and its other flags; an invalid one is a warning', () => {
    render(<DetailsSections described={TABLE} />);
    expect(rowOf('postgresql-details-indexes', 't_pkey')).toMatch(/primary/);
    expect(rowOf('postgresql-details-indexes', 't_pkey')).not.toMatch(/unique/);
    expect(rowOf('postgresql-details-indexes', 't_code_key')).toMatch(
      /unique · nulls not distinct · deferrable/
    );
    expect(screen.getByText('invalid')).toHaveClass('text-warning');
    expect(screen.getByText('primary')).not.toHaveClass('text-warning');
  });

  it('a deferrable constraint says deferred when it starts deferred, else deferrable', () => {
    render(<DetailsSections described={TABLE} />);
    expect(rowOf('postgresql-details-constraints', 't_later')).toMatch(/deferred/);
    expect(rowOf('postgresql-details-constraints', 't_soon')).toMatch(/deferrable/);
    expect(rowOf('postgresql-details-constraints', 't_soon')).not.toMatch(/deferred/);
  });

  it('a table with no definition has no Definition tab content', () => {
    const { container } = render(<RelationDefinition described={TABLE} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('a procedure with no arguments says none and has no Returns; a domain with no default says none', () => {
    const procedure = {
      ...ROUTINE,
      kind: 'procedure',
      arguments: '',
      result: null
    } as PostgresqlResourceDescription;
    const { unmount } = render(<DetailsSections described={procedure} />);
    expect(factOf('Arguments')).toBe('(none)');
    expect(screen.queryByText('Returns')).toBeNull();
    unmount();
    render(
      <DetailsSections
        described={
          {
            providerId: 'postgresql',
            kind: 'type',
            observedAt: 1,
            typeKind: 'domain',
            baseType: 'integer',
            default: null,
            notNull: false,
            constraints: []
          } as unknown as PostgresqlResourceDescription
        }
      />
    );
    expect(factOf('Default')).toBe('(none)');
    expect(factOf('Not null')).toBe('No');
  });
});

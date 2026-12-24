/**
 * The Schema modal's view, rendered with its real primitives and a plain controller object.
 *
 * Only two things are replaced: the modal frame (it needs the modal system's context) and the
 * autocomplete (its popover positions itself off layout happy-dom does not compute).
 */
import type {
  FieldFilter,
  SchemaModalController
} from '@renderer/features/modals/collection/schemaModal/schemaModal.types';
import { defaultCuration } from '@shared/schemaCuration';
import { summarizeSchema } from '@shared/schemaSummary';
import type { CollectionSchema, SchemaCuration } from '@shared/types';
import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({
    children,
    title,
    'data-testid': testId
  }: {
    children: React.ReactNode;
    title: string;
    'data-testid'?: string;
  }) =>
    React.createElement(
      'section',
      { role: 'dialog', 'aria-label': title, 'data-testid': testId },
      children
    )
}));

vi.mock('@renderer/components/autocompleteInput', () => ({
  AutocompleteInput: (props: {
    options: { value: string; label: string }[];
    onSelect: (value: string) => void;
    placeholder: string;
  }) =>
    React.createElement(
      'div',
      { 'data-testid': 'autocomplete', 'data-placeholder': props.placeholder },
      props.options.map((option) =>
        React.createElement(
          'button',
          { key: option.value, type: 'button', onClick: () => props.onSelect(option.value) },
          `pick ${option.label}`
        )
      )
    )
}));

const { SchemaView } = await import(
  '@renderer/features/modals/collection/schemaModal/schemaModal.view'
);

const SCHEMA: CollectionSchema = {
  version: 2,
  sampleSize: 500,
  analyzedAt: '2026-09-29T00:00:00.000Z',
  documentCount: 48210,
  fields: [
    { name: '_id', types: ['ObjectId'], count: 500, present: 500, eligible: 500 },
    { name: 'couponCode', types: ['string'], count: 118, present: 118, eligible: 500 },
    { name: 'nearlyAll', types: ['string'], count: 499, present: 499, eligible: 500 },
    {
      name: 'shippedAt',
      types: ['Date', 'null'],
      count: 500,
      present: 500,
      eligible: 500,
      typeCounts: { Date: 310, null: 190 }
    },
    {
      name: 'items',
      types: ['array<object>'],
      count: 500,
      present: 500,
      eligible: 500,
      items: 1604,
      nested: [
        {
          name: 'qty',
          types: ['Double', 'Int32'],
          count: 500,
          present: 1604,
          eligible: 1604,
          typeCounts: { Double: 48, Int32: 1556 }
        }
      ]
    },
    {
      name: 'status',
      types: ['string'],
      count: 500,
      present: 500,
      eligible: 500,
      enumValues: ['shipped', 'processing', 'on-hold'],
      values: [
        { value: 'shipped', type: 'string', count: 300 },
        { value: 'processing', type: 'string', count: 200 }
      ]
    },
    {
      name: 'zip',
      types: ['Int32', 'string'],
      count: 500,
      present: 500,
      eligible: 500,
      typeCounts: { Int32: 450, string: 50 }
    }
  ]
};

const CURATION: SchemaCuration = {
  ...defaultCuration(),
  fields: [
    {
      path: ['status'],
      edits: [{ value: 'on-hold', kind: 'add', at: '2026-09-20T00:00:00.000Z' }]
    }
  ]
};

function controller(overrides: Partial<SchemaModalController> = {}): SchemaModalController {
  const schema = overrides.schema === undefined ? SCHEMA : overrides.schema;
  return {
    sqlEngine: null,
    connectionName: 'Local',
    dbName: 'shop',
    collectionName: 'orders',
    sampleSize: 500,
    setSampleSize: vi.fn(),
    schema,
    curation: CURATION,
    summary: schema ? summarizeSchema(schema, [{ keys: { status: 1 } }]) : null,
    freshness: { reason: null, refreshDue: false },
    indexesByPath: new Map([['status', ['status_1']]]),
    isAnalyzing: false,
    analysisProgress: null,
    isCancelPending: false,
    handleAnalyze: vi.fn(),
    handleCancel: vi.fn(),
    tab: 'fields',
    setTab: vi.fn(),
    searchTerm: '',
    setSearchTerm: vi.fn(),
    filter: 'all' as FieldFilter,
    setFilter: vi.fn(),
    editCuration: vi.fn(),
    isSavingCuration: false,
    rulesDraft: CURATION.rules,
    setRulesDraft: vi.fn(),
    commitRules: vi.fn(),
    rulesPreview: { count: 1, current: 1, added: [], removed: [] },
    handleCopySchema: vi.fn(),
    copyPath: vi.fn(),
    insertPath: vi.fn(),
    canInsert: false,
    modalId: 'modal-1',
    closeModal: vi.fn(),
    ...overrides
  };
}

const row = (name: string) => {
  const cell = screen.getAllByText(name, { selector: 'span' })[0]!;
  return cell.closest('.group') as HTMLElement;
};

describe('SchemaView — the frame', () => {
  it('is titled Schema and keeps the test ids the demo video drives', () => {
    render(<SchemaView controller={controller()} />);
    expect(screen.getByRole('dialog', { name: 'Schema' })).toBeInTheDocument();
    expect(screen.getByTestId('schema-modal')).toBeInTheDocument();
    expect(screen.getByTestId('schema-analyze-btn')).toHaveTextContent('Re-analyze');
    expect(screen.getByTestId('schema-field-tree')).toBeInTheDocument();
  });

  it('says what the schema was built from, and flags one that may have changed', () => {
    render(
      <SchemaView
        controller={controller({
          freshness: { reason: 'grown', refreshDue: true, documentDelta: 3120 }
        })}
      />
    );
    expect(screen.getByText(/of 48.?210 documents/u)).toBeInTheDocument();
    expect(screen.getByText('May have changed')).toBeInTheDocument();
    expect(screen.getByText(/documents were added since/)).toBeInTheDocument();
    expect(screen.getByText(/1 change, kept through every analysis/)).toBeInTheDocument();
  });

  it('offers Analyze on a collection never analyzed', () => {
    render(<SchemaView controller={controller({ schema: null, curation: defaultCuration() })} />);
    expect(screen.getAllByText('No schema analyzed yet').length).toBeGreaterThan(0);
    expect(screen.getByTestId('schema-analyze-btn')).toHaveTextContent('Analyze');
    expect(screen.queryByTestId('schema-field-tree')).toBeNull();
  });

  it('keeps the tree on screen while an analysis runs, with a working Cancel', () => {
    const ctrl = controller({
      isAnalyzing: true,
      analysisProgress: { progress: 40, description: 'Sampled 200 / 500 documents...' }
    });
    render(<SchemaView controller={ctrl} />);
    expect(screen.getByTestId('schema-field-tree')).toBeInTheDocument();
    expect(screen.getByText('Sampled 200 / 500 documents...')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(ctrl.handleCancel).toHaveBeenCalled();
  });
});

describe('SchemaView — the Fields tab', () => {
  it('shows presence as exact counts, and never rounds 499 of 500 up', () => {
    render(<SchemaView controller={controller()} />);
    expect(within(row('couponCode')).getByText(/^118 \/ 500$/)).toBeInTheDocument();
    expect(within(row('nearlyAll')).getByText(/^499 \/ 500$/)).toBeInTheDocument();
    expect(screen.queryByText('required')).toBeNull();
  });

  it('shows each type with its share when a field has more than one', () => {
    render(<SchemaView controller={controller()} />);
    const shipped = row('shippedAt');
    expect(within(shipped).getByText('62%')).toBeInTheDocument();
    expect(within(shipped).getByText('38%')).toBeInTheDocument();
  });

  it('warns only about mixed types, and counts array children per item', () => {
    render(<SchemaView controller={controller()} />);
    expect(screen.getAllByText('mixed types')).toHaveLength(1);
    expect(within(row('zip')).getByText('mixed types')).toBeInTheDocument();
    // `qty` holds Int32 and Double, which is one JS number and not mixed.
    expect(within(row('qty')).queryByText('mixed types')).toBeNull();
    expect(within(row('qty')).getByText(/1.?604 items/u)).toBeInTheDocument();
  });

  it('marks indexed fields and the value the user added', () => {
    render(<SchemaView controller={controller()} />);
    expect(within(row('status')).getByText('indexed')).toBeInTheDocument();
    expect(screen.getByText('added by you')).toBeInTheDocument();
    expect(screen.getByText('60%')).toBeInTheDocument();
  });

  it('lists only the fields the chip filter and the search let through', () => {
    const { unmount } = render(<SchemaView controller={controller({ filter: 'sparse' })} />);
    expect(screen.getAllByText('couponCode').length).toBeGreaterThan(0);
    expect(screen.queryByText('shippedAt')).toBeNull();
    unmount();

    render(<SchemaView controller={controller({ searchTerm: 'processing' })} />);
    expect(screen.getAllByText('status').length).toBeGreaterThan(0);
    expect(screen.queryByText('couponCode')).toBeNull();
  });

  it('sets the filter from a chip', () => {
    const ctrl = controller();
    render(<SchemaView controller={ctrl} />);
    fireEvent.click(screen.getByTestId('schema-filter-mixed'));
    expect(ctrl.setFilter).toHaveBeenCalledWith('mixed');
  });

  it('removes and adds values through curation edits', () => {
    const ctrl = controller();
    render(<SchemaView controller={ctrl} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove processing' }));
    expect(ctrl.editCuration).toHaveBeenCalledWith({
      kind: 'removeValue',
      path: ['status'],
      value: 'processing'
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add value' }));
    const input = screen.getByRole('textbox', { name: 'Add a value to status' });
    fireEvent.change(input, { target: { value: 'returned' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(ctrl.editCuration).toHaveBeenCalledWith({
      kind: 'addValue',
      path: ['status'],
      value: 'returned'
    });
  });

  it('copies a path, and offers Insert only when an editor can take it', () => {
    const ctrl = controller();
    const { unmount } = render(<SchemaView controller={ctrl} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy items.qty' }));
    expect(ctrl.copyPath).toHaveBeenCalledWith(['items', 'qty']);
    expect(screen.queryByRole('button', { name: 'Insert into query' })).toBeNull();
    unmount();

    const inserting = controller({ canInsert: true });
    render(<SchemaView controller={inserting} />);
    fireEvent.click(within(row('couponCode')).getByRole('button', { name: 'Insert into query' }));
    expect(inserting.insertPath).toHaveBeenCalledWith(['couponCode']);
  });
});

describe('SchemaView — the Detection rules tab', () => {
  it('saves a number rule on blur and a toggle at once', () => {
    const ctrl = controller({ tab: 'rules' });
    render(<SchemaView controller={ctrl} />);
    const max = screen.getByLabelText('A field gets values when it has at most');
    fireEvent.change(max, { target: { value: '30' } });
    expect(ctrl.setRulesDraft).toHaveBeenCalled();
    fireEvent.blur(max);
    expect(ctrl.commitRules).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText('Array items (tags, roles)'));
    expect(ctrl.commitRules).toHaveBeenCalledTimes(2);
  });

  it('previews the rules on the stored sample, or says why it cannot', () => {
    const { unmount } = render(
      <SchemaView
        controller={controller({
          tab: 'rules',
          rulesPreview: { count: 2, current: 1, added: ['tags'], removed: [] }
        })}
      />
    );
    expect(screen.getByText(/Adds tags/)).toBeInTheDocument();
    unmount();
    render(<SchemaView controller={controller({ tab: 'rules', rulesPreview: null })} />);
    expect(screen.getByText(/Re-analyze to preview these rules/)).toBeInTheDocument();
  });

  it('adds a field to "always", and undoes an edit', () => {
    const ctrl = controller({ tab: 'rules' });
    render(<SchemaView controller={ctrl} />);
    const [always] = screen.getAllByTestId('autocomplete');
    fireEvent.click(within(always!).getByRole('button', { name: 'pick couponCode' }));
    expect(ctrl.editCuration).toHaveBeenCalledWith({
      kind: 'setMode',
      path: ['couponCode'],
      mode: 'always'
    });
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(ctrl.editCuration).toHaveBeenCalledWith({
      kind: 'undoEdit',
      path: ['status'],
      value: 'on-hold'
    });
  });
});

describe('SchemaView — a SQL table', () => {
  const SQL: CollectionSchema = {
    version: 2,
    sampleSize: 500,
    documentCount: 40_000,
    analyzedAt: '2026-09-30T01:00:00.000Z',
    sampling: { method: 'first-rows' },
    fields: [
      {
        name: 'big',
        types: ['int8'],
        count: 498,
        present: 498,
        eligible: 500,
        nulls: 2,
        distinct: 498,
        min: '-9223372036854775808',
        max: '9223372036854775807'
      }
    ]
  };

  it('lists columns with NULLs, distinct values and range, says how it sampled, and has no rules tab', () => {
    const schema = SQL;
    render(
      <SchemaView
        controller={controller({
          sqlEngine: 'postgresql',
          schema,
          summary: summarizeSchema(schema),
          curation: defaultCuration()
        })}
      />
    );
    expect(screen.getByText('NOT NULL')).toBeTruthy();
    expect(screen.getByText('2 NULL · 498 distinct')).toBeTruthy();
    expect(screen.getByTestId('schema-sql-range').textContent).toBe(
      '-9223372036854775808 to 9223372036854775807'
    );
    expect(screen.queryByTestId('schema-tab-rules')).toBeNull();
    expect(screen.getByText(/the first rows in the server's order/)).toBeTruthy();
    // `toLocaleString` writes the thousands separator of the test's locale.
    expect(document.body.textContent).toMatch(/Sampled 500 of 40\D000 \(estimated\) rows/);
  });

  it('a float column whose NaN and infinity came as NULL shows no statistics', () => {
    const schema: CollectionSchema = {
      ...SQL,
      fields: [
        { name: 'f64', types: ['Float64'], count: 1, present: 1, eligible: 2, statsUnknown: true }
      ]
    };
    render(
      <SchemaView
        controller={controller({
          sqlEngine: 'clickhouse',
          schema,
          summary: summarizeSchema(schema),
          curation: defaultCuration()
        })}
      />
    );
    expect(screen.getByTestId('schema-sql-stats-unknown').textContent).toBe(
      'Statistics unknown: this login gets NaN and infinity as NULL'
    );
    expect(screen.queryByTestId('schema-sql-range')).toBeNull();
    // No presence share: the NULL count it reads is wrong.
    expect(document.body.textContent).not.toContain('1 / 2');
  });
});

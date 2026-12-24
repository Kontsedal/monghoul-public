import type {
  GenerateDataController,
  SqlGenerateRowInfo,
  SqlGenerateView
} from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.types';
import { GenerateDataView } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.view';
import type { FieldNode } from '@shared/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbe {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean;
}

const probes = vi.hoisted(() => ({ selects: [] as SelectProbe[] }));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ children, title }: { children: React.ReactNode; title: string }) =>
    React.createElement('section', { role: 'dialog', 'aria-label': title }, children)
}));

vi.mock('@renderer/primitives/feedback/alertBox', () => ({
  AlertBox: ({ children, title }: { children: React.ReactNode; title?: string }) =>
    React.createElement('div', { role: 'alert' }, title, children)
}));

vi.mock('@renderer/primitives/feedback/progressBar', () => ({
  ProgressBar: ({ progress, description }: { progress: number; description: string }) =>
    React.createElement('div', { role: 'progressbar', 'aria-valuenow': progress }, description)
}));

vi.mock('@renderer/primitives/form/button', () => ({
  Button: ({
    children,
    loading,
    variant: _variant,
    size: _size,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    loading?: boolean;
    variant?: string;
    size?: string;
  }) => React.createElement('button', { ...props, 'data-loading': loading }, children)
}));

vi.mock('@renderer/primitives/form/checkbox', () => ({
  Checkbox: ({
    checked,
    onChange,
    disabled
  }: {
    checked: boolean;
    onChange: (checked: boolean) => void;
    disabled?: boolean;
  }) =>
    React.createElement('input', {
      type: 'checkbox',
      checked,
      disabled,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.checked)
    })
}));

vi.mock('@renderer/primitives/form/input', () => ({
  Input: ({
    inputSize: _inputSize,
    ...props
  }: React.InputHTMLAttributes<HTMLInputElement> & { inputSize?: string }) =>
    React.createElement('input', props)
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: ({
    selectSize: _selectSize,
    className: _className,
    ...props
  }: SelectProbe & { selectSize?: string; className?: string; disabled?: boolean }) => {
    probes.selects.push(props);
    return React.createElement(
      'select',
      {
        value: props.value,
        disabled: props.disabled,
        'data-current-value': props.value,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    );
  }
}));

vi.mock('@renderer/primitives/modal/modalBreadcrumb', () => ({
  ModalBreadcrumb: ({ segments }: { segments: Array<{ label: string }> }) =>
    React.createElement('nav', null, segments.map((segment) => segment.label).join(' / '))
}));

const field = (overrides: Partial<FieldNode>): FieldNode => ({
  id: 'field',
  name: 'field',
  type: 'string',
  enabled: true,
  nullProbability: 0,
  valueConfig: { mode: 'faker', fakerCategory: 'lorem', fakerMethod: 'word' },
  ...overrides
});

function makeController(overrides: Partial<GenerateDataController> = {}): GenerateDataController {
  return {
    connectionName: 'Local',
    dbName: 'shop',
    collectionName: 'orders',
    documentCount: '25',
    setDocumentCount: vi.fn(),
    fields: [],
    expandedNodes: new Set(),
    enabledCount: 0,
    addField: vi.fn(),
    updateField: vi.fn(),
    deleteField: vi.fn(),
    toggleExpanded: vi.fn(),
    previewDocs: [],
    previewLoading: false,
    previewError: null,
    handleCopyPreview: vi.fn(),
    isGenerating: false,
    inputsLocked: false,
    generateProgress: null,
    handleGenerate: vi.fn(),
    cancel: vi.fn(),
    modalId: 'generate-1',
    closeModal: vi.fn(),
    ...overrides
  };
}

describe('GenerateDataView', () => {
  beforeEach(() => {
    probes.selects.length = 0;
  });

  /**
   * The field row and the well it opens are laid on one column template, which makes a field's
   * settings begin under the field's name. They are separate grid containers, so nothing but this
   * test stops them drifting apart: they line up only because they carry the same template and the
   * same padding.
   *
   * It cannot see whether the columns land on the same pixels: happy-dom computes no layout, so
   * `grid-cols-[…]` is a string to it. `bun run layout:check 'Modals/Generate Data Expanded'`
   * and a CDP probe over the story answer that.
   */
  it('lays the row and the well it opens on one column template', () => {
    render(
      <GenerateDataView
        controller={makeController({
          fields: [field({ id: 'email', name: 'email', type: 'string' })],
          expandedNodes: new Set(['email']),
          enabledCount: 1
        })}
      />
    );

    const row = screen.getByTestId('generate-field-email');
    const template = /grid-cols-\[[^\]]+\]/;
    const rowTemplate = row.className.match(template)?.[0];
    expect(rowTemplate, 'the field row is a grid').toBeDefined();

    // The well is the row's next sibling, and it is a second grid on the same template holding
    // one item that starts at the NAME column.
    const well = row.nextElementSibling as HTMLElement | null;
    expect(well, 'an expanded field draws a well').not.toBeNull();
    expect(well!.className).toContain(rowTemplate!);

    // Same padding, or `1fr` resolves to a different number in each and the columns miss.
    for (const token of ['px-1.5']) {
      expect(row.className.split(/\s+/), token).toContain(token);
      expect(well!.className.split(/\s+/), token).toContain(token);
    }

    // The well's one item begins at column 4, which is NAME.
    const inner = well!.firstElementChild as HTMLElement;
    expect(inner.className.split(/\s+/)).toContain('col-start-4');
  });

  /**
   * One grouping mark, not four. The tint defines the region, so the well has no left border,
   * indent or blue heading.
   */
  it('groups a field’s settings with a tint and nothing else', () => {
    render(
      <GenerateDataView
        controller={makeController({
          fields: [field({ id: 'email', name: 'email', type: 'string' })],
          expandedNodes: new Set(['email']),
          enabledCount: 1
        })}
      />
    );

    const inner = (screen.getByTestId('generate-field-email').nextElementSibling as HTMLElement)
      .firstElementChild as HTMLElement;
    const tokens = inner.className.split(/\s+/);

    expect(tokens).toContain('bg-background-secondary');
    // `rounded-md` is the CONTROL tier, which is what a surface nested in the pane takes.
    expect(tokens).toContain('rounded-md');
    expect(tokens.filter((t) => t.startsWith('border'))).toEqual([]);
  });

  /** Every line in a well is `label | controls`, including the value line. */
  it('gives every setting in a well a label, with the null rate last', () => {
    render(
      <GenerateDataView
        controller={makeController({
          fields: [
            field({
              id: 'tags',
              name: 'tags',
              type: 'array',
              valueConfig: undefined,
              arrayConfig: {
                minLength: 1,
                maxLength: 3,
                elementType: 'string',
                elementValueConfig: { mode: 'faker', fakerCategory: 'lorem', fakerMethod: 'word' }
              }
            })
          ],
          expandedNodes: new Set(['tags']),
          enabledCount: 1
        })}
      />
    );

    const well = (screen.getByTestId('generate-field-tags').nextElementSibling as HTMLElement)
      .firstElementChild!.firstElementChild as HTMLElement;
    const labels = [...well.children].filter((c) => c.tagName === 'SPAN').map((c) => c.textContent);

    // The null rate reads last for every type, so one fact sits in one place.
    expect(labels).toEqual(['Length', 'Element', 'Value', 'Null %']);
  });

  it('handles the empty editor, the count, and modal actions', () => {
    const addField = vi.fn();
    const setDocumentCount = vi.fn();
    const closeModal = vi.fn();
    const controller = makeController({ addField, setDocumentCount, closeModal });
    render(<GenerateDataView controller={controller} />);

    expect(screen.getByText('Local / shop / orders')).toBeInTheDocument();
    expect(screen.getByTestId('generate-count')).toHaveAttribute('max', '100000');
    expect(screen.getByText('No fields configured')).toBeInTheDocument();
    expect(screen.getByText('Enable fields to see preview')).toBeInTheDocument();
    expect(screen.getByTestId('generate-start-btn')).toBeDisabled();

    fireEvent.change(screen.getByTestId('generate-count'), { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Field' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(setDocumentCount).toHaveBeenCalledWith('99');
    expect(addField).toHaveBeenCalledTimes(2);
    expect(closeModal).toHaveBeenCalledWith('generate-1');
  });

  it('renders preview, copies it, and starts generation', () => {
    const handleCopyPreview = vi.fn();
    const handleGenerate = vi.fn();
    render(
      <GenerateDataView
        controller={makeController({
          fields: [field({ id: 'name', name: 'name' })],
          enabledCount: 1,
          previewDocs: [{ name: 'Ada' }],
          handleCopyPreview,
          handleGenerate
        })}
      />
    );

    expect(screen.getByText(/1 field enabled/)).toBeInTheDocument();
    expect(screen.getByText(/"Ada"/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    fireEvent.click(screen.getByTestId('generate-start-btn'));
    expect(handleCopyPreview).toHaveBeenCalledOnce();
    expect(handleGenerate).toHaveBeenCalledOnce();
  });

  it('shows preview failures, loading, and cancellable generation progress', () => {
    const cancel = vi.fn();
    const { rerender } = render(
      <GenerateDataView controller={makeController({ previewLoading: true })} />
    );
    expect(screen.queryByText('Enable fields to see preview')).toBeNull();

    rerender(
      <GenerateDataView
        controller={makeController({ previewError: 'Faker crashed', enabledCount: 1 })}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Preview failed:Faker crashed');

    rerender(
      <GenerateDataView
        controller={makeController({
          isGenerating: true,
          enabledCount: 1,
          generateProgress: { progress: 42, description: 'Generating batch' } as never,
          cancel
        })}
      />
    );
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
    // One live control stops the run: no disabled Cancel beside it, and no Generate either.
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('generate-start-btn')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Generation' }));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('updates field identity and initializes each structural type transition', () => {
    const updateField = vi.fn();
    const deleteField = vi.fn();
    const toggleExpanded = vi.fn();
    const fields = [
      field({ id: 'string', name: 'name' }),
      field({
        id: 'number',
        name: 'score',
        type: 'number',
        valueConfig: { mode: 'range', numberRange: { min: 1, max: 10, decimals: 2 } }
      }),
      field({
        id: 'object',
        name: 'profile',
        type: 'object',
        valueConfig: undefined,
        children: []
      }),
      field({
        id: 'array',
        name: 'tags',
        type: 'array',
        valueConfig: undefined,
        arrayConfig: {
          minLength: 1,
          maxLength: 3,
          elementType: 'string',
          elementValueConfig: { mode: 'faker', fakerCategory: 'lorem', fakerMethod: 'word' }
        }
      })
    ];
    render(
      <GenerateDataView
        controller={makeController({
          fields,
          enabledCount: 4,
          updateField,
          deleteField,
          toggleExpanded
        })}
      />
    );

    const inputs = screen.getAllByRole('textbox');
    fireEvent.change(inputs[0]!, { target: { value: 'fullName' } });
    fireEvent.click(screen.getAllByRole('checkbox')[0]!);
    fireEvent.click(screen.getAllByRole('button', { name: 'Toggle field expansion' })[0]!);
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete field' })[0]!);

    const rowTypes = probes.selects.filter((select) => select.options.length === 7);
    act(() => rowTypes.find((select) => select.value === 'string')?.onChange('number'));
    act(() => rowTypes.find((select) => select.value === 'number')?.onChange('string'));
    act(() => rowTypes.find((select) => select.value === 'object')?.onChange('array'));
    act(() => rowTypes.find((select) => select.value === 'array')?.onChange('object'));

    expect(updateField).toHaveBeenCalledWith('string', { name: 'fullName' });
    expect(updateField).toHaveBeenCalledWith('string', { enabled: false });
    expect(updateField).toHaveBeenCalledWith(
      'string',
      expect.objectContaining({
        type: 'number',
        valueConfig: { mode: 'range', numberRange: { min: 0, max: 100, decimals: 0 } }
      })
    );
    expect(updateField).toHaveBeenCalledWith(
      'number',
      expect.objectContaining({
        type: 'string',
        valueConfig: expect.objectContaining({ mode: 'faker' })
      })
    );
    expect(updateField).toHaveBeenCalledWith(
      'object',
      expect.objectContaining({
        type: 'array',
        arrayConfig: expect.objectContaining({ minLength: 1 })
      })
    );
    expect(updateField).toHaveBeenCalledWith('array', expect.objectContaining({ type: 'object' }));
    expect(toggleExpanded).toHaveBeenCalledWith('string');
    expect(deleteField).toHaveBeenCalledWith('string');
  });

  it('edits primitive modes, range values, lists, and null probability', () => {
    const updateField = vi.fn();
    const fields = [
      field({ id: 'faker', name: 'title' }),
      field({
        id: 'range',
        name: 'quantity',
        type: 'number',
        nullProbability: 10,
        valueConfig: { mode: 'range', numberRange: { min: 2, max: 8, decimals: 1 } }
      }),
      field({
        id: 'literal',
        name: 'active',
        type: 'boolean',
        valueConfig: { mode: 'literal', literalValue: 'true' }
      }),
      field({ id: 'list', name: 'state', valueConfig: { mode: 'list', valueList: ['new', 'old'] } })
    ];
    render(
      <GenerateDataView
        controller={makeController({
          fields,
          expandedNodes: new Set(fields.map((item) => item.id)),
          enabledCount: 4,
          updateField
        })}
      />
    );

    const modeSelects = probes.selects.filter((select) =>
      select.options.some((option) => option.value === 'literal')
    );
    act(() => modeSelects.find((select) => select.value === 'faker')?.onChange('range'));
    act(() => modeSelects.find((select) => select.value === 'literal')?.onChange('list'));
    const fakerSelects = probes.selects.filter((select) => select.value === 'lorem');
    act(() => fakerSelects[0]?.onChange('person'));

    fireEvent.change(screen.getByPlaceholderText('Min'), { target: { value: '-4' } });
    fireEvent.change(screen.getByPlaceholderText('Max'), { target: { value: '' } });
    fireEvent.change(screen.getByTitle('Decimal places'), { target: { value: '-3' } });
    fireEvent.change(screen.getByPlaceholderText('Value'), { target: { value: 'false' } });
    fireEvent.change(screen.getByPlaceholderText('val1, val2, val3'), {
      target: { value: 'one, , two ' }
    });
    const numberInputs = screen.getAllByRole<HTMLInputElement>('spinbutton');
    fireEvent.change(numberInputs.find((input) => input.value === '10')!, {
      target: { value: '125' }
    });

    expect(updateField).toHaveBeenCalledWith(
      'range',
      expect.objectContaining({
        valueConfig: expect.objectContaining({ numberRange: expect.any(Object) })
      })
    );
    expect(updateField).toHaveBeenCalledWith(
      'literal',
      expect.objectContaining({ valueConfig: expect.objectContaining({ literalValue: 'false' }) })
    );
    expect(updateField).toHaveBeenCalledWith(
      'list',
      expect.objectContaining({
        valueConfig: expect.objectContaining({ valueList: ['one', 'two'] })
      })
    );
    expect(updateField).toHaveBeenCalledWith('range', { nullProbability: 100 });
  });

  it('edits object children and both primitive and object array configurations', () => {
    const updateField = vi.fn();
    const addField = vi.fn();
    const fields = [
      field({
        id: 'profile',
        name: 'profile',
        type: 'object',
        valueConfig: undefined,
        children: [field({ id: 'city', name: 'city' })]
      }),
      field({
        id: 'tags',
        name: 'tags',
        type: 'array',
        valueConfig: undefined,
        arrayConfig: {
          minLength: 2,
          maxLength: 4,
          elementType: 'string',
          elementValueConfig: { mode: 'list', valueList: ['a', 'b'] }
        }
      }),
      field({
        id: 'events',
        name: 'events',
        type: 'array',
        valueConfig: undefined,
        arrayConfig: { minLength: 0, maxLength: 1, elementType: 'object', elementChildren: [] }
      })
    ];
    render(
      <GenerateDataView
        controller={makeController({
          fields,
          expandedNodes: new Set(['profile', 'city', 'tags', 'events']),
          enabledCount: 4,
          updateField,
          addField
        })}
      />
    );

    expect(screen.getByText('No fields')).toBeInTheDocument();
    // The label is `Fields` and the Add beside it is named. It is one row of `label | control` like
    // `Value`, `Length` and `Null %`. Reached by its accessible name rather than by walking up to a
    // parent and taking the first button.
    const addButtons = screen.getAllByRole('button', { name: 'Add field to fields' });
    expect(addButtons).toHaveLength(2);
    fireEvent.click(addButtons[0]!);
    fireEvent.click(addButtons[1]!);

    const elementSelects = probes.selects.filter((select) => select.options.length === 6);
    act(() => elementSelects.find((select) => select.value === 'string')?.onChange('number'));
    act(() => elementSelects.find((select) => select.value === 'object')?.onChange('date'));

    const lengthInputs = screen
      .getAllByRole('spinbutton')
      .filter((input) => input.getAttribute('min') === '0');
    fireEvent.change(lengthInputs[0]!, { target: { value: '7' } });
    fireEvent.change(lengthInputs[1]!, { target: { value: '1' } });

    expect(addField).toHaveBeenCalledWith('profile');
    expect(addField).toHaveBeenCalledWith('events', true);
    expect(updateField).toHaveBeenCalledWith(
      'tags',
      expect.objectContaining({ arrayConfig: expect.objectContaining({ elementType: 'number' }) })
    );
    expect(updateField).toHaveBeenCalledWith(
      'events',
      expect.objectContaining({ arrayConfig: expect.objectContaining({ elementType: 'date' }) })
    );
  });
});

/**
 * The window on a SQL table: a column row shows its name and type as text and has no delete, the
 * pane has no Add, a locked column cannot be turned on, the chips sit under the row, a NOT NULL
 * column's null rate is locked, a source other than the generator replaces the value editor, and a
 * problem keeps Generate off.
 */
describe('GenerateDataView on a SQL table', () => {
  const info = (over: Partial<SqlGenerateRowInfo> & { column: string }): SqlGenerateRowInfo => ({
    typeText: 'integer',
    chips: [],
    locked: null,
    nullLocked: false,
    nullLockReason: null,
    source: 'value',
    sources: [{ value: 'value', label: 'Generator' }],
    ...over
  });

  const sqlView = (over: Partial<SqlGenerateView> = {}): SqlGenerateView => ({
    engine: 'postgresql',
    loading: false,
    loadError: null,
    rows: {
      'sql:owner': info({
        column: 'owner',
        chips: ['Foreign key to public.people', 'Required'],
        nullLocked: true,
        source: 'parent',
        sources: [
          { value: 'value', label: 'Generator' },
          { value: 'sequence', label: 'Count up' },
          { value: 'parent', label: 'Parent row' }
        ]
      }),
      'sql:twice': info({ column: 'twice', locked: 'twice is a generated column.' })
    },
    problem: null,
    notes: ['The table has 1 CHECK constraint.'],
    setSource: vi.fn(),
    ...over
  });

  const sqlFields = [
    field({
      id: 'sql:owner',
      name: 'owner',
      type: 'number',
      valueConfig: { mode: 'range', numberRange: { min: 1, max: 10, decimals: 0 } }
    }),
    field({ id: 'sql:twice', name: 'twice', type: 'number', enabled: false })
  ];

  it('shows fixed names and types, chips, a locked column and no Add or Delete', () => {
    const sql = sqlView();
    render(
      <GenerateDataView
        controller={makeController({
          fields: sqlFields,
          expandedNodes: new Set(['sql:owner']),
          enabledCount: 1,
          sql
        })}
      />
    );
    expect(screen.getByTestId('generate-column-owner').textContent).toBe('owner');
    expect(screen.queryByRole('button', { name: 'Delete field' })).toBeNull();
    expect(screen.queryByText('Add')).toBeNull();
    expect(screen.getByTestId('generate-column-facts-owner').textContent).toContain(
      'Foreign key to public.people'
    );
    expect(screen.getByTestId('generate-column-locked-twice').textContent).toBe(
      'twice is a generated column.'
    );
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map((box) => box.disabled)).toEqual([false, true]);
    // The parent row replaces the value editor; NOT NULL locks the null rate.
    expect(screen.getByText('Picks a row of the parent table for each row.')).toBeTruthy();
    expect((screen.getByTestId('generate-null-owner') as HTMLInputElement).disabled).toBe(true);
    const source = probes.selects.find((select) => select.value === 'parent');
    expect(source?.options.map((option) => option.label)).toEqual([
      'Generator',
      'Count up',
      'Parent row'
    ]);
    act(() => source?.onChange('sequence'));
    expect(sql.setSource).toHaveBeenCalledWith('sql:owner', 'sequence');
    expect(screen.getByText('The table has 1 CHECK constraint.')).toBeTruthy();
  });

  it('says why a compound parent row locks the null rate', () => {
    const sql = sqlView({
      rows: {
        'sql:owner': info({
          column: 'owner',
          nullLocked: true,
          nullLockReason: 'The columns of the foreign key fk_pair take one parent row together.',
          source: 'parent'
        })
      }
    });
    render(
      <GenerateDataView
        controller={makeController({
          fields: [sqlFields[0] as FieldNode],
          expandedNodes: new Set(['sql:owner']),
          enabledCount: 1,
          sql
        })}
      />
    );
    expect((screen.getByTestId('generate-null-owner') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId('generate-null-reason-owner').textContent).toContain('fk_pair');
  });

  it('locks the count and the fields while the review runs, not only the run', () => {
    probes.selects.length = 0;
    render(
      <GenerateDataView
        controller={makeController({
          fields: sqlFields,
          expandedNodes: new Set(['sql:owner']),
          enabledCount: 1,
          inputsLocked: true,
          sql: sqlView()
        })}
      />
    );
    expect((screen.getByTestId('generate-count') as HTMLInputElement).disabled).toBe(true);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.every((box) => box.disabled)).toBe(true);
    expect(probes.selects.every((select) => select.disabled === true)).toBe(true);
  });

  it('keeps Generate off for a problem and names it', () => {
    render(
      <GenerateDataView
        controller={makeController({
          fields: sqlFields,
          enabledCount: 1,
          sql: sqlView({ problem: 'Turn on owner: it has no default and cannot be NULL.' })
        })}
      />
    );
    expect(screen.getByTestId('generate-sql-problem').textContent).toBe(
      'Turn on owner: it has no default and cannot be NULL.'
    );
    expect((screen.getByTestId('generate-start-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a table it could not read', () => {
    render(
      <GenerateDataView
        controller={makeController({
          sql: sqlView({ rows: {}, loadError: 'Generate Data writes into a table.' })
        })}
      />
    );
    expect(screen.getByRole('alert').textContent).toContain('Generate Data writes into a table.');
    expect(screen.queryByText('No fields configured')).toBeNull();
  });
});

/**
 * A json, jsonb or array column's sub-tree: MongoDB's object editor with Add for a json column, and
 * MongoDB's array editor for a `T[]` column with the element type locked to the column's.
 */
describe('GenerateDataView: the sub-tree of a SQL json or array column', () => {
  const row = (column: string, typeText: string): SqlGenerateRowInfo => ({
    column,
    typeText,
    chips: [],
    locked: null,
    nullLocked: false,
    nullLockReason: null,
    source: 'value',
    sources: [{ value: 'value', label: 'Generator' }]
  });
  const view = (): SqlGenerateView => ({
    engine: 'postgresql',
    loading: false,
    loadError: null,
    rows: { 'sql:meta': row('meta', 'jsonb'), 'sql:tags': row('tags', 'integer[]') },
    problem: null,
    notes: [],
    setSource: vi.fn()
  });

  it('opens the object editor with Add for jsonb and the array editor with a fixed element', () => {
    const addField = vi.fn();
    render(
      <GenerateDataView
        controller={makeController({
          fields: [
            field({
              id: 'sql:meta',
              name: 'meta',
              type: 'object',
              valueConfig: undefined,
              children: [field({ id: 'child', name: 'plan' })]
            }),
            field({
              id: 'sql:tags',
              name: 'tags',
              type: 'array',
              valueConfig: undefined,
              arrayConfig: {
                minLength: 1,
                maxLength: 5,
                elementType: 'number',
                elementValueConfig: {
                  mode: 'range',
                  numberRange: { min: 1, max: 10, decimals: 0 }
                }
              }
            })
          ],
          expandedNodes: new Set(['sql:meta', 'sql:tags']),
          enabledCount: 3,
          addField,
          sql: view()
        })}
      />
    );
    // The child is a MongoDB row: its name is an input and it has a delete.
    expect((screen.getByDisplayValue('plan') as HTMLInputElement).disabled).toBe(false);
    expect(screen.getAllByRole('button', { name: 'Delete field' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add field to fields' }));
    expect(addField).toHaveBeenCalledWith('sql:meta');
    // The element select offers the primitives and object, never array (a type select does).
    const element = probes.selects.findLast(
      (select) =>
        select.options.some((option) => option.value === 'objectId') &&
        !select.options.some((option) => option.value === 'array')
    );
    expect(element?.value).toBe('number');
    expect((element as { disabled?: boolean } | undefined)?.disabled).toBe(true);
  });
});

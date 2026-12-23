import type { CreateIndexController } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, size, children }: { title: string; size: string; children: React.ReactNode }) =>
    React.createElement('section', { 'data-title': title, 'data-size': size }, children)
}));

import { CreateIndexView } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.view';

function makeController(overrides: Partial<CreateIndexController> = {}): CreateIndexController {
  return {
    connectionName: 'Production',
    dbName: 'sales',
    collectionName: 'orders',
    fields: [{ id: 'field-email', field: 'email', order: 1 }],
    addField: vi.fn(),
    removeField: vi.fn(),
    updateFieldName: vi.fn(),
    toggleFieldOrder: vi.fn(),
    moveFieldUp: vi.fn(),
    moveFieldDown: vi.fn(),
    availableFieldOptions: [
      { value: 'email', label: 'email', description: 'string' },
      { value: 'createdAt', label: 'createdAt', description: 'date' }
    ],
    indexName: '',
    setIndexName: vi.fn(),
    defaultIndexName: 'email_1',
    unique: false,
    setUnique: vi.fn(),
    sparse: false,
    setSparse: vi.fn(),
    partialFilterExpression: '',
    partialFilterError: null,
    setPartialFilterExpression: vi.fn(),
    collation: '',
    setCollation: vi.fn(),
    collationError: null,
    previewKeys: null,
    previewOptions: null,
    isPending: false,
    canSubmit: false,
    onSubmit: vi.fn(),
    modalId: 'create-index',
    closeModal: vi.fn(),
    ...overrides
  };
}

describe('CreateIndexView', () => {
  it('renders the single-field form and delegates edits, options, submission, and close', () => {
    const controller = makeController();
    const { container } = render(<CreateIndexView controller={controller} />);

    const modal = container.querySelector('section');
    expect(modal).toHaveAttribute('data-title', 'Create Index');
    expect(modal).toHaveAttribute('data-size', 'md');
    expect(screen.getByText('Production')).toBeInTheDocument();
    expect(screen.getByText('sales')).toBeInTheDocument();
    expect(screen.getByText('orders')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move field up' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove field' })).not.toBeInTheDocument();
    expect(screen.queryByText(/db\.collection/)).not.toBeInTheDocument();

    const field = screen.getByTestId('create-index-field-0');
    // Typing opens the list on its own, and the `focus` that follows must not close it: the whole
    // path was typed, so focus has nothing to add beyond the value in the field.
    fireEvent.change(field, { target: { value: 'customer.email' } });
    fireEvent.click(screen.getByRole('option', { name: /email.*string/ }));
    fireEvent.click(screen.getByTestId('create-index-order-0'));
    const addField = screen.getByTestId('create-index-add-field');
    // A control, so the control edge, as the other dashed Add buttons.
    expect(addField).toHaveClass('border-[var(--color-border-control)]');
    fireEvent.mouseEnter(addField);
    fireEvent.mouseLeave(addField);
    expect(addField).toBeEnabled();
    fireEvent.click(addField);
    fireEvent.change(screen.getByTestId('create-index-name'), {
      target: { value: 'idx_customer_email' }
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /Unique/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Sparse/ }));
    fireEvent.change(screen.getByPlaceholderText('{ "status": "active" }'), {
      target: { value: '{ "status": "paid" }' }
    });

    expect(controller.updateFieldName).toHaveBeenNthCalledWith(1, 'field-email', 'customer.email');
    expect(controller.updateFieldName).toHaveBeenNthCalledWith(2, 'field-email', 'email');
    expect(controller.toggleFieldOrder).toHaveBeenCalledWith('field-email');
    expect(controller.addField).toHaveBeenCalledOnce();
    expect(controller.setIndexName).toHaveBeenCalledWith('idx_customer_email');
    expect(controller.setUnique).toHaveBeenCalledWith(true);
    expect(controller.setSparse).toHaveBeenCalledWith(true);
    expect(controller.setPartialFilterExpression).toHaveBeenCalledWith('{ "status": "paid" }');

    const submit = screen.getByTestId('create-index-submit');
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest('form')!);
    expect(controller.onSubmit).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controller.closeModal).toHaveBeenCalledWith('create-index');
  });

  it('renders compound-field ordering controls and the live command preview', () => {
    const controller = makeController({
      fields: [
        { id: 'field-email', field: 'email', order: 1 },
        { id: 'field-created', field: 'createdAt', order: -1 }
      ],
      previewKeys: { email: 1, createdAt: -1 },
      previewOptions: { name: 'idx_email_created', unique: true },
      canSubmit: true
    });
    const { container } = render(<CreateIndexView controller={controller} />);

    const moveUp = screen.getAllByRole('button', { name: 'Move field up' });
    const moveDown = screen.getAllByRole('button', { name: 'Move field down' });
    expect(moveUp[0]).toBeDisabled();
    expect(moveUp[1]).toBeEnabled();
    expect(moveDown[0]).toBeEnabled();
    expect(moveDown[1]).toBeDisabled();

    fireEvent.click(moveDown[0]!);
    fireEvent.click(moveUp[1]!);
    const removeField = screen.getAllByRole('button', { name: 'Remove field' })[1]!;
    fireEvent.mouseEnter(removeField);
    fireEvent.mouseLeave(removeField);
    expect(removeField).toBeEnabled();
    // The shared `dangerGhost` look, not a hand-built copy of it.
    expect(removeField.className).toContain('enabled:hover:text-error');
    fireEvent.click(removeField);
    fireEvent.click(screen.getByTestId('create-index-order-1'));
    expect(controller.moveFieldDown).toHaveBeenCalledWith(0);
    expect(controller.moveFieldUp).toHaveBeenCalledWith(1);
    expect(controller.removeField).toHaveBeenCalledWith('field-created');
    expect(controller.toggleFieldOrder).toHaveBeenCalledWith('field-created');

    const text = container.textContent?.replace(/\s+/g, ' ');
    expect(text).toContain("db.collection('orders').createIndex(");
    expect(text).toContain('email: 1, createdAt: -1');
    // The options in the keys' shell style, not raw JSON.
    expect(text).toContain("{ name: 'idx_email_created', unique: true }");
    expect(screen.getByTestId('create-index-submit')).toBeEnabled();
  });

  // The modal floor: the field is a `FormRow` field, so below the floor it takes a line
  // of its own and the order buttons, the toggle and Remove go under it. A scene shows the result.
  it('gives each index field a row that wraps below the modal floor', () => {
    render(
      <CreateIndexView
        controller={makeController({
          fields: [
            { id: 'a', field: 'customerId', order: 1 },
            { id: 'b', field: 'placedAt', order: -1 }
          ]
        })}
      />
    );

    const toggle = screen.getByTestId('create-index-order-1');
    const row = toggle.parentElement!;
    expect(row.className).toContain('@max-modal-floor/modal:flex-wrap');
    const field = row.querySelector('.flex-1');
    expect(field?.className).toContain('@max-modal-floor/modal:basis-full');
    expect(field?.className).toContain('@max-modal-floor/modal:order-first');
    expect(row.querySelector('[aria-label="Remove field"]')).not.toBeNull();
  });

  it('locks the footer and reports pending creation', () => {
    const controller = makeController({ isPending: true, canSubmit: true });
    render(<CreateIndexView controller={controller} />);

    expect(screen.getByRole('button', { name: 'Creating...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  /*
   * BOTH halves, because either one alone is the defect. The message without the border leaves the
   * field the caption is about looking exactly like the fields it is not; the border without the
   * message says something is wrong and not what.
   */
  it('marks the partial filter field and prints why it does not parse', () => {
    const controller = makeController({
      partialFilterExpression: '{archived:',
      partialFilterError: 'Not valid JSON',
      canSubmit: false
    });
    render(<CreateIndexView controller={controller} />);

    expect(screen.getByText('Not valid JSON')).toBeInTheDocument();
    expect(screen.getByTestId('create-index-partial-filter')).toHaveAttribute(
      'aria-invalid',
      'true'
    );
    // The message is tied to the field, so a screen reader says WHY it is invalid. The view hands
    // the message to `FormField` and only the border to `Textarea`, so the field has to share its
    // error id, or the textarea is invalid with no description.
    expect(screen.getByTestId('create-index-partial-filter')).toHaveAccessibleDescription(
      'Not valid JSON'
    );
    expect(screen.getByTestId('create-index-submit')).toBeDisabled();
  });

  it('marks nothing while the filter parses', () => {
    const controller = makeController({ partialFilterExpression: '{ "archived": false }' });
    render(<CreateIndexView controller={controller} />);

    expect(screen.queryByText('Not valid JSON')).toBeNull();
    expect(screen.getByTestId('create-index-partial-filter')).not.toHaveAttribute(
      'aria-invalid',
      'true'
    );
    expect(screen.getByTestId('create-index-partial-filter')).not.toHaveAttribute(
      'aria-describedby'
    );
  });

  it('puts the collation with the other options under the keys, as one line, with no error while empty', () => {
    const controller = makeController({});
    render(<CreateIndexView controller={controller} />);
    const collation = screen.getByTestId('create-index-collation');
    expect(collation.tagName).toBe('INPUT');
    expect(collation).not.toHaveAttribute('aria-invalid', 'true');
    // After the key fields and the partial filter in the form's order, not above the keys.
    const filter = screen.getByTestId('create-index-partial-filter');
    expect(
      filter.compareDocumentPosition(collation) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      screen.getByTestId('create-index-name').compareDocumentPosition(collation) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('marks the collation field and prints why it does not parse', () => {
    const controller = makeController({
      collation: '{"strength": 2}',
      collationError: 'Must name a locale, like { "locale": "en" }',
      canSubmit: false
    });
    render(<CreateIndexView controller={controller} />);
    expect(screen.getByTestId('create-index-collation')).toHaveAccessibleDescription(
      'Must name a locale, like { "locale": "en" }'
    );
  });
});

/**
 * Enter in a field with the browser's implicit submission: the form submits unless the keydown
 * was prevented. happy-dom does not submit a form on Enter, so the test does what the browser
 * does.
 */
function pressEnter(field: HTMLElement) {
  const notPrevented = fireEvent.keyDown(field, { key: 'Enter' });
  if (notPrevented) act(() => field.closest('form')?.requestSubmit());
}

describe('CreateIndexView: Enter in the field list', () => {
  it('picks the active suggestion and does not create the index', () => {
    const controller = makeController({ fields: [{ id: 'field-new', field: '', order: 1 }] });
    render(<CreateIndexView controller={controller} />);
    const field = screen.getByTestId('create-index-field-0');
    fireEvent.focus(field);

    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    pressEnter(field);

    expect(controller.updateFieldName).toHaveBeenCalledWith('field-new', 'createdAt');
    expect(controller.onSubmit).not.toHaveBeenCalled();
  });

  it('with no active suggestion, submits the form as before', () => {
    const controller = makeController({ fields: [{ id: 'field-new', field: '', order: 1 }] });
    render(<CreateIndexView controller={controller} />);
    const field = screen.getByTestId('create-index-field-0');
    fireEvent.focus(field);

    pressEnter(field);

    expect(controller.updateFieldName).not.toHaveBeenCalled();
    expect(controller.onSubmit).toHaveBeenCalledOnce();
  });
});

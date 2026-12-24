import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { ConnectionModalShellView } from '@renderer/features/modals/system/connectionModal/connectionModalShell.view';
import { postgresqlFormController } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.controller';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The connection modal's shell view: the Database type row over the engine form, a selector on Add,
 * fixed text on Edit, and nothing with one engine.
 */

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({
    children,
    title,
    dismissable
  }: {
    children: React.ReactNode;
    title: string;
    dismissable?: boolean;
  }) =>
    React.createElement(
      'section',
      { role: 'dialog', 'aria-label': title, 'data-dismissable': String(dismissable ?? true) },
      children
    )
}));

vi.mock('@renderer/components/colorPicker', () => ({
  ColorPicker: () => React.createElement('div', null, 'color')
}));

/** A case that needs the real selector's focus sets this; the others get a native select. */
const real = vi.hoisted(() => ({ Select: null as React.FC<never> | null }));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: {
    value: string;
    onChange: (value: string) => void;
    options: Array<{ value: string; label: string }>;
    autoFocus?: boolean;
    'data-testid'?: string;
  }) =>
    real.Select
      ? React.createElement(real.Select, props as never)
      : React.createElement(
          'select',
          {
            value: props.value,
            'data-testid': props['data-testid'],
            onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
              props.onChange(event.target.value)
          },
          props.options.map((option) =>
            React.createElement('option', { key: option.value, value: option.value }, option.label)
          )
        )
}));

const CHOICES = [
  { id: 'mongodb', displayName: 'MongoDB' },
  { id: 'postgresql', displayName: 'PostgreSQL' }
];

/** A shell api over a real PostgreSQL form, with the shell's own values as plain signals. */
function shellApi(mode: 'add' | 'edit', show: boolean) {
  const form = createTestController(postgresqlFormController, {
    deps: {
      trpc: { providerProfiles: { list: { query: async () => [] } }, operations: {} },
      toast: {},
      modals: { close: vi.fn() },
      confirm: {},
      dialog: {}
    } as never,
    props: { mode: 'add', modalId: 'm' }
  });
  return {
    mode,
    modalId: 'm',
    databaseType: signal<'mongodb' | 'postgresql'>('postgresql'),
    choices: signal(show ? CHOICES : CHOICES.slice(0, 1)),
    showDatabaseType: signal(show),
    databaseTypeName: signal('PostgreSQL'),
    changeDatabaseType: vi.fn(async () => {}),
    switched: signal(false),
    isLoading: signal(false),
    dismissable: signal(true),
    mongoForm: signal(null),
    postgresqlForm: signal(form.api),
    // The shell holds a ClickHouse form too; these cases mount PostgreSQL's.
    clickhouseForm: signal(null),
    sqliteForm: signal(null),
    redisForm: signal(null)
  };
}

describe('ConnectionModalShellView', () => {
  it('Add with two engines: a Database type selector before the name', () => {
    const api = shellApi('add', true);
    render(<ConnectionModalShellView api={api as never} />);
    const select = screen.getByTestId('connection-database-type') as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'MongoDB',
      'PostgreSQL'
    ]);
    expect(
      select.compareDocumentPosition(screen.getByTestId('connection-name-input')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.change(select, { target: { value: 'mongodb' } });
    expect(api.changeDatabaseType).toHaveBeenCalledWith('mongodb');
    expect(screen.getByRole('dialog', { name: 'Create Connection' })).toBeTruthy();
  });

  it('Edit with two engines: fixed text, no selector', () => {
    render(<ConnectionModalShellView api={shellApi('edit', true) as never} />);
    const row = screen.getByTestId('connection-database-type');
    expect(row.tagName).toBe('SPAN');
    expect(row.textContent).toBe('PostgreSQL');
    expect(screen.getByRole('dialog', { name: 'Edit Connection' })).toBeTruthy();
  });

  it('a Test or a Save in flight keeps the modal open on Escape and a backdrop click', () => {
    const api = shellApi('add', true);
    const { rerender } = render(<ConnectionModalShellView api={api as never} />);
    expect(screen.getByRole('dialog').getAttribute('data-dismissable')).toBe('true');
    // The shell's `dismissable`: off while a Test or a Save runs, unless it waits for a sign-in.
    api.dismissable.set(false);
    rerender(<ConnectionModalShellView api={api as never} />);
    expect(screen.getByRole('dialog').getAttribute('data-dismissable')).toBe('false');
  });

  it('one engine: no Database type at all', () => {
    render(<ConnectionModalShellView api={shellApi('add', false) as never} />);
    expect(screen.queryByTestId('connection-database-type')).toBeNull();
    expect(screen.queryByText('Database Type')).toBeNull();
  });
});

describe('the focus after a Database type switch', () => {
  it('a first open focuses the name; after a switch the new selector takes the focus', async () => {
    const actual = await vi.importActual<typeof import('@renderer/primitives/form/select')>(
      '@renderer/primitives/form/select'
    );
    real.Select = actual.Select as React.FC<never>;
    try {
      const first = render(<ConnectionModalShellView api={shellApi('add', true) as never} />);
      expect(document.activeElement).toBe(screen.getByTestId('connection-name-input'));
      first.unmount();

      const api = shellApi('add', true);
      api.switched.set(true);
      render(<ConnectionModalShellView api={api as never} />);
      expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Database Type' }));
    } finally {
      real.Select = null;
    }
  });
});

import { ResourcePicker } from '@renderer/features/userManagement/components/resourcePicker';
import type { ResourceSpec } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: {
    value: string;
    onChange: (value: string) => void;
    options: Array<{ value: string; label: string }>;
  }) =>
    React.createElement(
      'select',
      {
        'aria-label': 'resource kind',
        value: props.value,
        onChange: (e: React.ChangeEvent<HTMLSelectElement>) => props.onChange(e.target.value)
      },
      props.options.map((o) =>
        React.createElement('option', { key: o.value, value: o.value }, o.label)
      )
    )
}));

const renderPicker = (value: ResourceSpec, roleDb = 'admin') => {
  const onChange = vi.fn();
  const view = render(<ResourcePicker value={value} onChange={onChange} roleDb={roleDb} />);
  return { ...view, onChange };
};

const kindSelect = () => screen.getByRole('combobox', { name: 'resource kind' });

describe('ResourcePicker', () => {
  // The modal floor: the two inputs are `FormRow` fields, so the role modal stacks them
  // at a 280px window rather than squeezing them to 77px each. Only a scene can see the stack.
  it('puts the database and the collection in a row that stacks below the modal floor', () => {
    renderPicker({ db: 'shop', collection: 'orders' } as ResourceSpec);

    const row = screen.getByTestId('resource-picker-namespace');
    expect(row.className).toContain('@max-modal-floor/modal:flex-wrap');
    for (const placeholder of ['database', 'collection (blank = all)']) {
      const field = screen.getByPlaceholderText(placeholder).closest('div.flex-1');
      expect(field?.parentElement).toBe(row);
      expect(field?.className).toContain('@max-modal-floor/modal:basis-full');
    }
  });

  it('recognises a namespace and shows its database and collection', () => {
    renderPicker({ db: 'shop', collection: 'orders' } as ResourceSpec);

    expect(kindSelect()).toHaveValue('namespace');
    expect(screen.getByPlaceholderText('database')).toHaveValue('shop');
    expect(screen.getByPlaceholderText('collection (blank = all)')).toHaveValue('orders');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('recognises a cluster-wide resource and warns about it', () => {
    renderPicker({ cluster: true } as ResourceSpec);

    expect(kindSelect()).toHaveValue('cluster');
    expect(screen.queryByPlaceholderText('database')).toBeNull();
    expect(screen.getByText(/affect the whole deployment/)).toBeInTheDocument();
  });

  it('recognises anyResource and warns harder', () => {
    renderPicker({ anyResource: true } as ResourceSpec);

    expect(kindSelect()).toHaveValue('anyResource');
    expect(screen.getByText(/access to everything/)).toBeInTheDocument();
    expect(screen.queryByText(/whole deployment/)).toBeNull();
  });

  it('seeds a new namespace from the role’s own database', () => {
    const { onChange } = renderPicker({ cluster: true } as ResourceSpec, 'reporting');

    fireEvent.change(kindSelect(), { target: { value: 'namespace' } });
    expect(onChange).toHaveBeenCalledWith({ db: 'reporting', collection: '' });
  });

  it('switches to the two powerful kinds', () => {
    const { onChange } = renderPicker({ db: 'shop', collection: '' } as ResourceSpec);

    fireEvent.change(kindSelect(), { target: { value: 'cluster' } });
    expect(onChange).toHaveBeenCalledWith({ cluster: true });

    fireEvent.change(kindSelect(), { target: { value: 'anyResource' } });
    expect(onChange).toHaveBeenLastCalledWith({ anyResource: true });
  });

  it('edits each half of the namespace without losing the other', () => {
    const { onChange, rerender } = renderPicker({
      db: 'shop',
      collection: 'orders'
    } as ResourceSpec);

    fireEvent.change(screen.getByPlaceholderText('database'), { target: { value: 'store' } });
    expect(onChange).toHaveBeenLastCalledWith({ db: 'store', collection: 'orders' });

    rerender(
      <ResourcePicker
        value={{ db: 'store', collection: 'orders' } as ResourceSpec}
        onChange={onChange}
        roleDb="admin"
      />
    );
    fireEvent.change(screen.getByPlaceholderText('collection (blank = all)'), {
      target: { value: 'items' }
    });
    expect(onChange).toHaveBeenLastCalledWith({ db: 'store', collection: 'items' });
  });

  it('treats a blank collection as "every collection in the database"', () => {
    renderPicker({ db: 'shop', collection: '' } as ResourceSpec);

    const collection = screen.getByPlaceholderText('collection (blank = all)');
    expect(collection).toHaveValue('');
    expect(collection).toHaveAttribute('placeholder', 'collection (blank = all)');
  });
});

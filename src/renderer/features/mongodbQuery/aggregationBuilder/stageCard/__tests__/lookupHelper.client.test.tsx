import type { DbSchema } from '@renderer/editor/mongodb/types';
import { LookupHelper } from '@renderer/features/mongodbQuery/aggregationBuilder/stageCard/lookupHelper';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/primitives/form/select', () => ({
  Select: ({
    options,
    value,
    onChange,
    placeholder
  }: {
    options: Array<{ value: string; label: string }>;
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
  }) =>
    React.createElement(
      'select',
      {
        value,
        'aria-label': placeholder,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) => onChange(event.target.value)
      },
      React.createElement('option', { value: '' }, placeholder),
      options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    )
}));

const schemas = [
  {
    collectionName: 'customers',
    schema: {
      fields: [
        { name: '_id' },
        {
          name: 'profile',
          nested: [{ name: 'email' }, { name: 'address', nested: [{ name: 'city' }] }]
        }
      ]
    }
  },
  { collectionName: 'orders', schema: { fields: [{ name: 'number' }] } }
] as unknown as DbSchema[];

/**
 * The helper holds no copy of its fields: it reads them from `body` on every render. So a case
 * that makes several edits needs a parent that feeds each `onChange` back in, as the stage card
 * does.
 */
function Controlled({
  initial,
  onChange,
  ...rest
}: { initial: string; onChange: (body: string) => void } & Omit<
  React.ComponentProps<typeof LookupHelper>,
  'body' | 'onChange'
>) {
  const [body, setBody] = React.useState(initial);
  return (
    <LookupHelper
      body={body}
      onChange={(next) => {
        setBody(next);
        onChange(next);
      }}
      {...rest}
    />
  );
}

describe('LookupHelper', () => {
  it('parses a lookup body and exposes local and nested foreign fields', () => {
    const onChange = vi.fn();
    render(
      <LookupHelper
        body={
          '{ from: "customers", localField: "customerId", foreignField: "profile.email", as: "customer" }'
        }
        onChange={onChange}
        dbSchemas={schemas}
        fieldPaths={['_id', 'customerId']}
      />
    );

    expect(screen.getByRole('combobox', { name: 'collection' })).toHaveValue('customers');
    expect(screen.getByDisplayValue('customer')).toBeInTheDocument();
    expect(screen.getAllByRole('combobox', { name: 'field' })[0]).toHaveValue('customerId');
    expect(screen.getAllByRole('combobox', { name: 'field' })[1]).toHaveValue('profile.email');
    expect(screen.getByRole('option', { name: 'profile.address.city' })).toBeInTheDocument();
  });

  it('generates a body for each field edit and auto-names a default join', () => {
    const onChange = vi.fn();
    render(
      <Controlled
        initial={'{ from: "", localField: "", foreignField: "_id", as: "joined" }'}
        onChange={onChange}
        dbSchemas={schemas}
        fieldPaths={['customerId']}
      />
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'collection' }), {
      target: { value: 'customers' }
    });
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('as: "customers"'));

    fireEvent.change(screen.getByPlaceholderText('result field'), { target: { value: 'buyer' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('as: "buyer"'));
    fireEvent.change(screen.getAllByRole('combobox', { name: 'field' })[0]!, {
      target: { value: 'customerId' }
    });
    fireEvent.change(screen.getAllByRole('combobox', { name: 'field' })[1]!, {
      target: { value: 'profile.address.city' }
    });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.stringContaining('foreignField: "profile.address.city"')
    );
  });

  it('falls back to text inputs when the schema offers no options', () => {
    const onChange = vi.fn();
    render(
      <LookupHelper
        body={'{ from: 123, localField: null, foreignField: false, as: [] }'}
        onChange={onChange}
        dbSchemas={[]}
        fieldPaths={[]}
      />
    );
    expect(screen.getByPlaceholderText('result field')).toHaveValue('');

    fireEvent.change(screen.getByPlaceholderText('field'), { target: { value: 'accountId' } });
    expect(onChange).toHaveBeenLastCalledWith(
      '{ from: 123, localField: "accountId", foreignField: false, as: [] }'
    );
  });

  it('turns the form off for a body that is not an object, and never overwrites it', () => {
    // The form is off rather than showing the last values it parsed: otherwise the first edit would
    // replace the user's unfinished code with a fresh four-key object.
    const onChange = vi.fn();
    render(
      <LookupHelper body="{ from: 'cust" onChange={onChange} dbSchemas={[]} fieldPaths={[]} />
    );

    expect(screen.getByTestId('lookup-not-object')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('field')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('keeps let and pipeline when a field changes, and says it does', () => {
    const body = `{
  from: 'orders',
  let: { customer: '$_id' },
  pipeline: [{ $match: { $expr: { $eq: ['$customerId', '$$customer'] } } }],
  as: 'orders'
}`;
    const onChange = vi.fn();
    render(<LookupHelper body={body} onChange={onChange} dbSchemas={[]} fieldPaths={[]} />);

    expect(screen.getByTestId('lookup-other-keys')).toHaveTextContent(
      'This stage also has let and pipeline.'
    );
    fireEvent.change(screen.getByPlaceholderText('result field'), {
      target: { value: 'history' }
    });
    expect(onChange).toHaveBeenLastCalledWith(body.replace("as: 'orders'", "as: 'history'"));
  });

  it('collapses, expands, and keeps an explicit alias when the collection changes', () => {
    const onChange = vi.fn();
    render(
      <LookupHelper
        body={'{ from: "orders", localField: "_id", foreignField: "number", as: "records" }'}
        onChange={onChange}
        dbSchemas={schemas}
        fieldPaths={['_id']}
      />
    );

    const collapse = screen.getByRole('button', { name: /Lookup Helper/ });
    fireEvent.click(collapse);
    const expand = screen.getByRole('button', { name: /Lookup Helper/ });
    fireEvent.mouseEnter(expand);
    fireEvent.mouseLeave(expand);
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(expand);

    fireEvent.change(screen.getByRole('combobox', { name: 'collection' }), {
      target: { value: 'customers' }
    });
    expect(onChange).toHaveBeenCalledWith(expect.stringContaining('as: "records"'));
  });
});

import { Checkbox } from '@renderer/primitives/form/checkbox/index';
import { FileLocationPicker } from '@renderer/primitives/form/fileLocationPicker/index';
import { Input } from '@renderer/primitives/form/input/index';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup/index';
import { Select } from '@renderer/primitives/form/select/index';
import { Textarea } from '@renderer/primitives/form/textarea/index';
import {
  FormField,
  FormGrid,
  FormRow,
  FormRowField,
  FormSection
} from '@renderer/primitives/layout/formSection/index';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MdStorage } from 'react-icons/md';
import { describe, expect, it } from 'vitest';

describe('FormSection', () => {
  it('renders a title, an optional icon, and children', () => {
    const { container } = render(
      <FormSection title="Connection" icon={MdStorage}>
        <span>section body</span>
      </FormSection>
    );
    expect(screen.getByText('Connection')).toBeInTheDocument();
    expect(screen.getByText('section body')).toBeInTheDocument();
    expect(container.querySelector('svg')).toBeInTheDocument();
  });

  it.each(['default', 'outlined', 'subtle'] as const)('renders the %s variant', (variant) => {
    render(
      <FormSection title="T" variant={variant}>
        <span>c</span>
      </FormSection>
    );
    expect(screen.getByText('T')).toBeInTheDocument();
  });
});

describe('FormField', () => {
  it('renders a label, a required marker, and children', () => {
    render(
      <FormField label="Host" required>
        <input aria-label="host-input" />
      </FormField>
    );
    expect(screen.getByText('Host')).toBeInTheDocument();
    expect(screen.getByText('*')).toBeInTheDocument();
    expect(screen.getByLabelText('host-input')).toBeInTheDocument();
  });

  it('renders an error and hides the description while errored', () => {
    render(
      <FormField label="Host" error="Bad host" description="hint">
        <input />
      </FormField>
    );
    expect(screen.getByText('Bad host')).toBeInTheDocument();
    expect(screen.queryByText('hint')).toBeNull();
  });

  /**
   * `FormField` prints the message, so the control inside cannot point at it by itself. The field
   * hands its error id down, and `Input` and `Textarea` take it as `aria-describedby`. Create
   * Index's partial filter was the case: `aria-invalid` with no description, so the field said it
   * was wrong and not why.
   */
  it('describes the control inside it by its error message', () => {
    render(
      <>
        <FormField label="Filter" error="Not valid JSON">
          <Textarea invalid data-testid="area" />
        </FormField>
        <FormField label="Host" error="Bad host">
          <Input invalid data-testid="field" />
        </FormField>
      </>
    );

    expect(screen.getByTestId('area')).toHaveAccessibleDescription('Not valid JSON');
    expect(screen.getByTestId('field')).toHaveAccessibleDescription('Bad host');
  });

  it('adds no description while the field has no error', () => {
    render(
      <FormField label="Host" description="hint">
        <Input data-testid="field" />
      </FormField>
    );
    expect(screen.getByTestId('field')).not.toHaveAttribute('aria-describedby');
  });

  it("keeps a control's own error, and gives a nested field none of the outer message", () => {
    render(
      <FormField label="Outer" error="Outer is wrong">
        <Input error="Own message" data-testid="own" />
        <FormField label="Inner">
          <Input data-testid="nested" />
        </FormField>
      </FormField>
    );

    expect(screen.getByTestId('own')).toHaveAccessibleDescription('Own message');
    expect(screen.getByTestId('nested')).not.toHaveAttribute('aria-describedby');
  });

  /**
   * The field's label named only the `role="group"` around the control, so a screen reader said
   * "Host, group" and then "edit text" with no name. The control now takes the label as its name
   * through a context, the same way it takes the error id.
   */
  it('names each kind of control inside it with its label', () => {
    const noop = () => {};
    render(
      <>
        <FormField label="Host">
          <Input />
        </FormField>
        <FormField label="Filter">
          <Textarea />
        </FormField>
        <FormField label="Mode">
          <Select options={[{ value: 'a', label: 'A' }]} value="a" onChange={noop} />
        </FormField>
        <FormField label="Format">
          <SegmentedGroup options={[{ key: 'a', label: 'A' }]} value="a" onChange={noop} />
        </FormField>
        <FormField label="Retry">
          <Checkbox checked={false} onChange={noop} />
        </FormField>
        <FormField label="File location">
          <FileLocationPicker value="" onChange={noop} onBrowse={noop} />
        </FormField>
      </>
    );

    expect(screen.getByRole('textbox', { name: 'Host' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Filter' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Format' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Retry' })).toBeInTheDocument();
    // A field with a button beside its box: the box takes the label, the button keeps its text.
    expect(screen.getByRole('textbox', { name: 'File location' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Browse' })).toBeInTheDocument();

    const select = screen.getByRole('combobox', { name: 'Mode' });
    fireEvent.click(select);
    expect(screen.getByRole('listbox', { name: 'Mode' })).toBeInTheDocument();
  });

  it('says "(required)" in the name where the eye sees a star', () => {
    render(
      <FormField label="Host" required>
        <Input />
      </FormField>
    );

    expect(screen.getByRole('textbox', { name: 'Host (required)' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Host (required)' })).toBeInTheDocument();
    expect(screen.getByText('*')).toHaveAttribute('aria-hidden', 'true');
  });

  it("keeps a control's own name: aria-label, aria-labelledby, its label prop, a <label htmlFor>", () => {
    const noop = () => {};
    render(
      <>
        <FormField label="Field one">
          <Input aria-label="Own aria-label" />
        </FormField>
        <FormField label="Field two">
          <span id="own-label">Own labelledby</span>
          <Input aria-labelledby="own-label" />
        </FormField>
        <FormField label="Field three">
          <Input label="Own label prop" />
        </FormField>
        <FormField label="Field four">
          <label htmlFor="own-for">Own htmlFor</label>
          <Textarea id="own-for" />
        </FormField>
        <FormField label="Field five">
          <Select options={[]} onChange={noop} aria-label="Own select name" />
        </FormField>
        <FormField label="Field six">
          <Select options={[]} onChange={noop} label="Own select label" />
        </FormField>
        <FormField label="Field seven">
          <SegmentedGroup
            options={[{ key: 'a', label: 'A' }]}
            value="a"
            onChange={noop}
            ariaLabel="Own group name"
          />
        </FormField>
      </>
    );

    for (const name of ['Own aria-label', 'Own labelledby', 'Own label prop', 'Own htmlFor']) {
      expect(screen.getByRole('textbox', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('combobox', { name: 'Own select name' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Own select label' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Own group name' })).toBeInTheDocument();
    for (const field of ['one', 'two', 'three', 'four']) {
      expect(screen.queryByRole('textbox', { name: `Field ${field}` })).toBeNull();
    }
  });

  /**
   * A field that holds several controls keeps its label on the group, and each control answers to
   * its own name. Two boxes named after one label would be two fields a screen reader cannot tell
   * apart.
   */
  it('keeps the group label for a field of two named controls', () => {
    const noop = () => {};
    render(
      <FormField label="Database Name">
        <Input aria-label="Database name" />
        <Select options={[]} onChange={noop} aria-label="Existing database" />
      </FormField>
    );

    const group = screen.getByRole('group', { name: 'Database Name' });
    expect(within(group).getByRole('textbox', { name: 'Database name' })).toBeInTheDocument();
    expect(within(group).getByRole('combobox', { name: 'Existing database' })).toBeInTheDocument();
  });

  it('gives no name to a control outside a labelled field, and none of the outer label to a nested field', () => {
    render(
      <>
        <FormField>
          <Input data-testid="unlabelled" />
        </FormField>
        <FormField label="Outer">
          <FormField>
            <Input data-testid="nested" />
          </FormField>
        </FormField>
      </>
    );

    expect(screen.getByTestId('unlabelled')).not.toHaveAttribute('aria-labelledby');
    expect(screen.getByTestId('nested')).not.toHaveAttribute('aria-labelledby');
  });

  it('renders the description when there is no error', () => {
    render(
      <FormField label="Host" description="hint">
        <input />
      </FormField>
    );
    expect(screen.getByText('hint')).toBeInTheDocument();
  });

  it('supports inline layout', () => {
    render(
      <FormField label="Host" inline>
        <input aria-label="inline-input" />
      </FormField>
    );
    expect(screen.getByText('Host')).toBeInTheDocument();
    expect(screen.getByLabelText('inline-input')).toBeInTheDocument();
  });

  /**
   * The modal floor: below it an inline field puts its label above the input. happy-dom computes no
   * layout, so this holds the container variants; the scenes at 280px show the result.
   */
  it('stacks an inline field below the modal floor', () => {
    render(
      <FormField label="Host" inline>
        <input aria-label="inline-input" />
      </FormField>
    );
    const group = screen.getByRole('group', { name: 'Host' });
    expect(group.className).toContain('@max-modal-floor/modal:flex-col');
    expect(group.className).toContain('@max-modal-floor/modal:items-stretch');
  });
});

describe('FormRow', () => {
  it('wraps below the modal floor, and gives each field a full line first', () => {
    render(
      <FormRow data-testid="row" className="gap-2">
        <button type="button">Up</button>
        <FormRowField>
          <input aria-label="first" />
        </FormRowField>
        <FormRowField>
          <input aria-label="second" />
        </FormRowField>
      </FormRow>
    );
    const row = screen.getByTestId('row');
    expect(row.className).toContain('@max-modal-floor/modal:flex-wrap');
    expect(row.className).toContain('gap-2');
    for (const name of ['first', 'second']) {
      const field = screen.getByLabelText(name).parentElement!;
      expect(field.className).toContain('flex-1');
      expect(field.className).toContain('@max-modal-floor/modal:basis-full');
      expect(field.className).toContain('@max-modal-floor/modal:order-first');
    }
  });
});

describe('FormGrid', () => {
  it('renders its children', () => {
    render(
      <FormGrid cols={2}>
        <span>a</span>
        <span>b</span>
      </FormGrid>
    );
    expect(screen.getByText('a')).toBeInTheDocument();
    expect(screen.getByText('b')).toBeInTheDocument();
  });
});

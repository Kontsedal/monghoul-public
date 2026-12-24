import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { Checkbox } from './index';

const meta: Meta<typeof Checkbox> = {
  title: 'Components/Checkbox',
  component: Checkbox,
  argTypes: {
    size: { control: 'select', options: ['sm', 'md'] }
  }
};

export default meta;
type Story = StoryObj<typeof Checkbox>;

export const Unchecked: Story = {
  args: { checked: false, label: 'Accept terms', onChange: () => {} }
};

export const Checked: Story = {
  args: { checked: true, label: 'Accept terms', onChange: () => {} }
};

export const WithDescription: Story = {
  args: {
    checked: true,
    label: 'Auto-sync collections',
    description: 'Automatically refresh collection list when switching databases',
    onChange: () => {}
  }
};

export const Indeterminate: Story = {
  args: { checked: false, indeterminate: true, label: 'Select all', onChange: () => {} }
};

export const Disabled: Story = {
  args: { checked: true, label: 'Locked option', disabled: true, onChange: () => {} }
};

export const Interactive: Story = {
  render: () => {
    const [checks, setChecks] = useState({ a: true, b: false, c: false });
    const allChecked = Object.values(checks).every(Boolean);
    const someChecked = Object.values(checks).some(Boolean);
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <Checkbox
          checked={allChecked}
          indeterminate={someChecked && !allChecked}
          label="Select all"
          onChange={(v) => setChecks({ a: v, b: v, c: v })}
        />
        <div style={{ marginLeft: 24, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Checkbox
            checked={checks.a}
            label="Option A"
            size="sm"
            onChange={(v) => setChecks({ ...checks, a: v })}
          />
          <Checkbox
            checked={checks.b}
            label="Option B"
            size="sm"
            onChange={(v) => setChecks({ ...checks, b: v })}
          />
          <Checkbox
            checked={checks.c}
            label="Option C"
            size="sm"
            onChange={(v) => setChecks({ ...checks, c: v })}
          />
        </div>
      </div>
    );
  }
};

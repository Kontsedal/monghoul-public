import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { Select } from './index';

const meta: Meta<typeof Select> = {
  title: 'Components/Select',
  component: Select,
  argTypes: {
    selectSize: { control: 'select', options: ['xs', 'sm', 'md'] }
  }
};

export default meta;
type Story = StoryObj<typeof Select>;

const sampleOptions = [
  { value: 'find', label: 'Find' },
  { value: 'aggregate', label: 'Aggregate' },
  { value: 'insert', label: 'Insert Document' },
  { value: 'update', label: 'Update Document' },
  { value: 'delete', label: 'Delete Document' }
];

export const Default: Story = {
  args: { options: sampleOptions, placeholder: 'Select operation...' }
};

export const WithValue: Story = {
  args: { options: sampleOptions, value: 'aggregate' }
};

export const WithLabel: Story = {
  args: { options: sampleOptions, label: 'Operation Type', value: 'find' }
};

export const WithColors: Story = {
  args: {
    options: [
      { value: 'prod', label: 'Production', color: '#ef4444' },
      { value: 'staging', label: 'Staging', color: '#f59e0b' },
      { value: 'dev', label: 'Development', color: '#22c55e' }
    ],
    value: 'staging',
    label: 'Environment'
  }
};

export const WithDescriptions: Story = {
  args: {
    options: [
      { value: 'local', label: 'Local', description: 'localhost:27017' },
      { value: 'atlas', label: 'Atlas', description: 'cluster0.mongodb.net' },
      { value: 'docker', label: 'Docker', description: 'mongo:27017' }
    ],
    label: 'Connection'
  }
};

export const Disabled: Story = {
  args: { options: sampleOptions, value: 'find', disabled: true }
};

export const Searchable: Story = {
  render: () => {
    const [value, setValue] = useState('');
    return (
      <div style={{ width: 240 }}>
        <Select
          options={sampleOptions}
          value={value}
          onChange={setValue}
          label="Searchable"
          searchable
        />
      </div>
    );
  }
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, width: 240 }}>
      <Select options={sampleOptions} value="find" selectSize="xs" />
      <Select options={sampleOptions} value="find" selectSize="sm" />
      <Select options={sampleOptions} value="find" selectSize="md" />
    </div>
  )
};

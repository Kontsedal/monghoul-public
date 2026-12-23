import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { MdFilterList } from 'react-icons/md';
import { Dropdown } from './index';

const meta: Meta<typeof Dropdown> = {
  title: 'Components/Dropdown',
  component: Dropdown,
  parameters: { layout: 'centered' }
};

export default meta;
type Story = StoryObj<typeof Dropdown>;

const dbOptions = [
  { value: 'users', label: 'users' },
  { value: 'orders', label: 'orders' },
  { value: 'products', label: 'products' },
  { value: 'sessions', label: 'sessions' },
  { value: 'analytics', label: 'analytics' }
];

export const Default: Story = {
  render: () => {
    const [val, setVal] = useState('users');
    return <Dropdown options={dbOptions} value={val} onChange={setVal} label="DB" />;
  }
};

export const WithIcon: Story = {
  render: () => {
    const [val, setVal] = useState('');
    return (
      <Dropdown
        options={dbOptions}
        value={val}
        onChange={setVal}
        placeholder="Filter..."
        icon={<MdFilterList size={12} />}
      />
    );
  }
};

export const WithColors: Story = {
  render: () => {
    const [val, setVal] = useState('prod');
    return (
      <Dropdown
        options={[
          { value: 'prod', label: 'Production', color: '#ef4444' },
          { value: 'staging', label: 'Staging', color: '#f59e0b' },
          { value: 'dev', label: 'Development', color: '#22c55e' }
        ]}
        value={val}
        onChange={setVal}
      />
    );
  }
};

export const Searchable: Story = {
  render: () => {
    const [val, setVal] = useState('');
    const collections = Array.from({ length: 20 }, (_, i) => ({
      value: `col_${i}`,
      label:
        [
          'users',
          'orders',
          'products',
          'sessions',
          'logs',
          'events',
          'metrics',
          'profiles',
          'payments',
          'notifications'
        ][i % 10] + (i >= 10 ? `_${i}` : '')
    }));
    return (
      <Dropdown
        options={collections}
        value={val}
        onChange={setVal}
        searchable
        placeholder="Collection..."
      />
    );
  }
};

export const Disabled: Story = {
  render: () => <Dropdown options={dbOptions} value="users" disabled label="DB" />
};

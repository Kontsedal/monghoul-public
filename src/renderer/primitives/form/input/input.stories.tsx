import type { Meta, StoryObj } from '@storybook/react';
import { Input } from './index';

const meta: Meta<typeof Input> = {
  title: 'Components/Input',
  component: Input,
  argTypes: {
    inputSize: { control: 'select', options: ['sm', 'md'] }
  }
};

export default meta;
type Story = StoryObj<typeof Input>;

export const Default: Story = {
  args: { placeholder: 'Enter text...' }
};

export const WithLabel: Story = {
  args: { label: 'Database Name', placeholder: 'my-database' }
};

export const WithError: Story = {
  args: { label: 'Connection URI', placeholder: 'mongodb://...', error: 'Invalid connection URI' }
};

export const Small: Story = {
  args: { inputSize: 'sm', placeholder: 'Small input' }
};

export const Disabled: Story = {
  args: { label: 'Read Only', value: 'Cannot edit this', disabled: true }
};

export const AllStates: Story = {
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, width: 320 }}>
      <Input label="Default" placeholder="Type something..." />
      <Input label="With Value" value="Hello World" onChange={() => {}} />
      <Input label="Error State" placeholder="Required" error="This field is required" />
      <Input label="Disabled" value="Read only" disabled />
      <Input label="Small" inputSize="sm" placeholder="Compact" />
    </div>
  )
};

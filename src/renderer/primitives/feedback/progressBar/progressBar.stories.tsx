import type { Meta, StoryObj } from '@storybook/react';
import { ProgressBar } from './index';

const meta: Meta<typeof ProgressBar> = {
  title: 'Components/ProgressBar',
  component: ProgressBar,
  argTypes: {
    variant: { control: 'select', options: ['primary', 'warning', 'info'] },
    compact: { control: 'boolean' }
  }
};

export default meta;
type Story = StoryObj<typeof ProgressBar>;

export const Default: Story = {
  args: { progress: 45, description: 'Exporting documents...' }
};

export const Complete: Story = {
  args: { progress: 100, description: 'Export complete' }
};

export const Warning: Story = {
  args: { progress: 80, description: 'Storage 80% full', variant: 'warning' }
};

export const Compact: Story = {
  args: { progress: 60, description: 'Importing...', compact: true }
};

export const AllVariants: Story = {
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, width: 320 }}>
      <ProgressBar progress={35} description="Primary" variant="primary" />
      <ProgressBar progress={80} description="Warning" variant="warning" />
      <ProgressBar progress={50} description="Info" variant="info" />
    </div>
  )
};

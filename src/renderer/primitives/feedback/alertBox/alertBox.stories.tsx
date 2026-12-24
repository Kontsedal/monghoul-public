import type { Meta, StoryObj } from '@storybook/react';
import { AlertBox } from './index';

const meta: Meta<typeof AlertBox> = {
  title: 'Components/AlertBox',
  component: AlertBox,
  argTypes: {
    variant: { control: 'select', options: ['info', 'warning', 'error'] }
  }
};

export default meta;
type Story = StoryObj<typeof AlertBox>;

export const Info: Story = {
  args: {
    variant: 'info',
    title: 'Note',
    children: 'This collection uses a capped size of 256 MB.'
  }
};

export const Warning: Story = {
  args: {
    variant: 'warning',
    title: 'Warning',
    children: 'Dropping this collection cannot be undone.'
  }
};

export const ErrorVariant: Story = {
  args: {
    variant: 'error',
    title: 'Error',
    children: 'Failed to connect: Authentication failed.'
  }
};

export const WithoutTitle: Story = {
  args: {
    variant: 'info',
    children: 'Indexes will be rebuilt after the import completes.'
  }
};

export const AllVariants: Story = {
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, width: 400 }}>
      <AlertBox variant="info" title="Info">
        Queries are cached for 5 minutes by default.
      </AlertBox>
      <AlertBox variant="warning" title="Warning">
        This operation will modify 1,234 documents.
      </AlertBox>
      <AlertBox variant="error" title="Connection Error">
        ECONNREFUSED: Could not reach mongodb://localhost:27017
      </AlertBox>
    </div>
  )
};

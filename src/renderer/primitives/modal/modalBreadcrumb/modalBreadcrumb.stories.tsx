import type { Meta, StoryObj } from '@storybook/react';
import { ModalBreadcrumb } from './index';

const meta: Meta<typeof ModalBreadcrumb> = {
  title: 'Components/ModalBreadcrumb',
  component: ModalBreadcrumb
};

export default meta;
type Story = StoryObj<typeof ModalBreadcrumb>;

export const CollectionPath: Story = {
  args: {
    segments: [
      { label: 'Production' },
      { label: 'myDatabase' },
      { label: 'users', highlight: true }
    ]
  }
};

export const IndexPath: Story = {
  args: {
    segments: [
      { label: 'localhost:27017' },
      { label: 'analytics' },
      { label: 'events' },
      { label: 'idx_timestamp_1', highlight: true }
    ]
  }
};

export const SingleSegment: Story = {
  args: {
    segments: [{ label: 'New Connection', highlight: true }]
  }
};

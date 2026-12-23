import type { Meta, StoryObj } from '@storybook/react';
import { MdDelete, MdFileDownload } from 'react-icons/md';
import { Button } from './index';

const meta: Meta<typeof Button> = {
  title: 'Components/Button',
  component: Button,
  argTypes: {
    variant: { control: 'select', options: ['primary', 'secondary', 'danger', 'ghost', 'link'] },
    size: { control: 'select', options: ['xs', 'sm', 'md'] },
    loading: { control: 'boolean' },
    disabled: { control: 'boolean' }
  }
};

export default meta;
type Story = StoryObj<typeof Button>;

export const Primary: Story = {
  args: { children: 'Primary Button', variant: 'primary' }
};

export const Secondary: Story = {
  args: { children: 'Secondary Button', variant: 'secondary' }
};

export const Danger: Story = {
  args: { children: 'Delete', variant: 'danger' }
};

export const Ghost: Story = {
  args: { children: 'Ghost', variant: 'ghost' }
};

/** A link in a line of text: it takes the line's size and adds no box. */
export const Link: Story = {
  render: () => (
    <p className="text-11 text-foreground-tertiary">
      Run by an AI assistant over MCP · <Button variant="link">View in AI Activity</Button>
    </p>
  )
};

export const Loading: Story = {
  args: { children: 'Saving...', variant: 'primary', loading: true }
};

export const Disabled: Story = {
  args: { children: 'Disabled', variant: 'primary', disabled: true }
};

/**
 * LOADING WITH AN ICON. `Loading` above passes one string child; Report Issue's Download button
 * and the log viewer's bulk Delete both pass an icon AND a label. Both are shown at the width they
 * get, the first `w-full` inside a `md` modal.
 */
export const LoadingWithIcon: Story = {
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, width: 420 }}>
      <Button variant="primary" size="sm" loading className="w-full">
        <MdFileDownload size={14} />
        Collecting...
      </Button>
      <Button variant="danger" size="xs" loading>
        <MdDelete size={12} />
        Delete (3)
      </Button>
      <Button variant="primary" size="md" loading>
        <MdFileDownload size={14} />
        Collecting...
      </Button>
    </div>
  )
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <Button size="xs">Extra Small</Button>
      <Button size="sm">Small</Button>
      <Button size="md">Medium</Button>
    </div>
  )
};

export const AllVariants: Story = {
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 12 }}>
        <Button variant="primary">Primary</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="danger">Danger</Button>
        <Button variant="ghost">Ghost</Button>
      </div>
      <div style={{ display: 'flex', gap: 12 }}>
        <Button variant="primary" loading>
          Primary
        </Button>
        <Button variant="secondary" loading>
          Secondary
        </Button>
        <Button variant="danger" loading>
          Danger
        </Button>
        <Button variant="ghost" loading>
          Ghost
        </Button>
      </div>
      <div style={{ display: 'flex', gap: 12 }}>
        <Button variant="primary" disabled>
          Primary
        </Button>
        <Button variant="secondary" disabled>
          Secondary
        </Button>
        <Button variant="danger" disabled>
          Danger
        </Button>
        <Button variant="ghost" disabled>
          Ghost
        </Button>
      </div>
    </div>
  )
};

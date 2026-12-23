import type { Meta, StoryObj } from '@storybook/react';
import { Loader } from './index';

const meta: Meta<typeof Loader> = {
  title: 'Components/Loader',
  component: Loader
};

export default meta;
type Story = StoryObj<typeof Loader>;

export const Small: Story = {
  args: { size: 'small' }
};

export const Medium: Story = {
  args: { size: 'medium' }
};

export const Large: Story = {
  args: { size: 'large' }
};

export const WithMessage: Story = {
  args: { size: 'medium', message: 'Connecting to database...' }
};

export const FullScreen: Story = {
  parameters: { layout: 'fullscreen' },
  args: { size: 'large', fullScreen: true, message: 'Loading workspace...', showLogo: true }
};

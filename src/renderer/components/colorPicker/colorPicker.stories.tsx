import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { ColorPicker } from './index';

const meta: Meta<typeof ColorPicker> = {
  title: 'Components/ColorPicker',
  component: ColorPicker,
  parameters: { layout: 'centered' }
};

export default meta;
type Story = StoryObj<typeof ColorPicker>;

export const Default: Story = {
  render: () => {
    const [color, setColor] = useState('#3b82f6');
    return <ColorPicker value={color} onChange={setColor} />;
  }
};

export const NoColor: Story = {
  render: () => {
    const [color, setColor] = useState('');
    return <ColorPicker value={color} onChange={setColor} />;
  }
};

export const CustomColor: Story = {
  render: () => {
    const [color, setColor] = useState('#8b5cf6');
    return <ColorPicker value={color} onChange={setColor} />;
  }
};

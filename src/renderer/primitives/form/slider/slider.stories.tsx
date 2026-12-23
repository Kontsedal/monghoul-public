import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { Slider, type SliderProps } from './index';

/**
 * The design-system reference for the range control. The app-level scene that draws it for
 * real is `Drawers/Theme Editor` — the Adjust section's four sliders.
 */
const meta: Meta<typeof Slider> = {
  title: 'Components/Slider',
  component: Slider
};
export default meta;
type Story = StoryObj<typeof Slider>;

/** Every story is interactive, because a slider with no state cannot be dragged. */
function Live({ initial, ...rest }: Omit<SliderProps, 'value' | 'onChange'> & { initial: number }) {
  const [value, setValue] = useState(initial);
  return <Slider {...rest} value={value} onChange={setValue} />;
}

/** A signed offset around zero: the fill is anchored at the reset point, not the left edge. */
export const SignedOffset: Story = {
  render: () => (
    <div style={{ width: 320 }}>
      <Live
        label="Hue shift"
        initial={38}
        min={-180}
        max={180}
        resetValue={0}
        formatValue={(v) => `${v > 0 ? '+' : ''}${v}°`}
      />
    </div>
  )
};

/** The unsigned case: no `resetValue`, so the fill runs from the minimum. */
export const Unsigned: Story = {
  render: () => (
    <div style={{ width: 320 }}>
      <Live label="Opacity" initial={70} min={0} max={100} formatValue={(v) => `${v}%`} />
    </div>
  )
};

/** The theme editor's stack, so the label column and readout column can be judged as a set. */
export const Stack: Story = {
  render: () => (
    <div className="flex flex-col gap-3" style={{ width: 320 }}>
      <Live
        label="Hue shift"
        initial={-24}
        min={-180}
        max={180}
        resetValue={0}
        formatValue={(v) => `${v > 0 ? '+' : ''}${v}°`}
      />
      <Live
        label="Saturation"
        initial={12}
        min={-100}
        max={100}
        resetValue={0}
        formatValue={(v) => `${v > 0 ? '+' : ''}${v}%`}
      />
      <Live
        label="Contrast"
        initial={0}
        min={-50}
        max={50}
        resetValue={0}
        formatValue={(v) => `${v > 0 ? '+' : ''}${v}`}
      />
    </div>
  )
};

export const Disabled: Story = {
  render: () => (
    <div style={{ width: 320 }}>
      <Slider
        label="Saturation"
        value={20}
        min={-100}
        max={100}
        resetValue={0}
        onChange={() => {}}
        disabled
      />
    </div>
  )
};

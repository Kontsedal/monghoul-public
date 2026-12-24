import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { MdDarkMode, MdHistory, MdLightMode, MdPlayArrow, MdStorage } from 'react-icons/md';
import { Input } from '../input';
import { SegmentedGroup, type SegmentedGroupProps } from './index';

/**
 * The design-system reference for the pick-one control. The app-level
 * scenes that draw it for real are `Tab Views/Cluster Monitor`, `Tab Views/User Management`,
 * `Query Tab/Date Helper Single`, `Modals/Add Connection` and `Drawers/Theme Editor`.
 */
const meta: Meta<typeof SegmentedGroup> = {
  title: 'Components/SegmentedGroup',
  component: SegmentedGroup
};
export default meta;
type Story = StoryObj<typeof SegmentedGroup>;

const VIEWS = [
  { key: 'metrics', label: 'Metrics' },
  { key: 'operations', label: 'Operations' }
] as const;

/** Every story is interactive, because a segmented control with no state cannot be tried. */
function Live<K extends string | number>({
  initial,
  ...rest
}: Omit<SegmentedGroupProps<K>, 'value' | 'onChange'> & { initial: K }) {
  const [value, setValue] = useState<K>(initial);
  return <SegmentedGroup {...rest} value={value} onChange={setValue} />;
}

export const Default: Story = {
  render: () => <Live options={VIEWS} initial="metrics" ariaLabel="Monitor view" />
};

/** The three rungs, so a size picked for a row can be compared against the row it joins. */
export const Sizes: Story = {
  render: () => (
    <div className="flex flex-col gap-3 items-start">
      {(['xs', 'sm', 'md'] as const).map((size) => (
        <div key={size} className="flex items-center gap-2">
          <span className="text-10 w-6 text-foreground-tertiary">{size}</span>
          <Live options={VIEWS} initial="metrics" size={size} ariaLabel={`Monitor view ${size}`} />
        </div>
      ))}
    </div>
  )
};

/**
 * The claim this primitive exists to make: a group standing beside a field shares its box. Same
 * height, same 6px corner, same `--color-border-control` edge, same `background-secondary`
 * ground. Measure the GROUP against the field, not the segments — the group is what draws the
 * border.
 */
export const BesideAField: Story = {
  render: () => (
    <div className="flex items-center gap-2" style={{ width: '100%', maxWidth: 380 }}>
      <Live options={VIEWS} initial="operations" size="sm" ariaLabel="Monitor view" />
      <Input value="orders" onChange={() => {}} inputSize="sm" />
    </div>
  )
};

export const WithIcons: Story = {
  render: () => (
    <Live
      options={[
        { key: 'live', label: 'Live', icon: MdPlayArrow },
        { key: 'history', label: 'History', icon: MdHistory },
        { key: 'profiler', label: 'Profiler', icon: MdStorage }
      ]}
      initial="live"
      ariaLabel="Slow query view"
    />
  )
};

/** `fill` — the segments share the group's width, which is what a drawer column wants. */
export const Fill: Story = {
  render: () => (
    <div style={{ width: '100%', maxWidth: 260 }}>
      <Live
        options={[
          { key: 'dark', label: 'Dark', icon: MdDarkMode },
          { key: 'light', label: 'Light', icon: MdLightMode }
        ]}
        initial="dark"
        size="sm"
        fill
        ariaLabel="Theme base"
      />
    </div>
  )
};

/** A numeric key type, which is what the poll interval and the profiling level carry. */
export const NumericKeys: Story = {
  render: () => (
    <Live
      options={[
        { key: 1000, label: '1s' },
        { key: 5000, label: '5s' },
        { key: 10000, label: '10s' },
        { key: 30000, label: '30s' }
      ]}
      initial={5000}
      ariaLabel="Refresh interval"
    />
  )
};

/** A badge after the label, and the whole group out of reach while a write is in flight. */
export const BadgeAndDisabled: Story = {
  render: () => (
    <div className="flex flex-col gap-3 items-start">
      <Live
        options={[
          { key: 'live', label: 'Live', icon: MdPlayArrow },
          {
            key: 'history',
            label: 'History',
            icon: MdHistory,
            badge: (
              <span className="ml-0.5 text-10 font-mono tabular-nums px-1 rounded bg-background-secondary text-foreground-tertiary">
                12
              </span>
            )
          }
        ]}
        initial="live"
        ariaLabel="Slow query view"
      />
      <Live
        options={[
          { key: 0, label: 'Off' },
          { key: 1, label: 'Slow' },
          { key: 2, label: 'All' }
        ]}
        initial={1}
        disabled
        ariaLabel="Profiling level"
      />
    </div>
  )
};

/**
 * `layout="tiles"`: the same radio group as a wrapping grid of pictures, for up to six options.
 * The New theme form's style tiles are the one in the app (`Drawers/Theme Editor New Theme`).
 * Narrow the frame to watch the tiles fall to a second row instead of squeezing.
 */
export const Tiles: Story = {
  render: () => (
    <div style={{ width: '100%', maxWidth: 320 }}>
      <Live
        layout="tiles"
        options={['#2cba7a', '#3b82f6', '#8b5cf6', '#ec4899', '#f97316'].map((hex, i) => ({
          key: hex,
          label: ['Green', 'Blue', 'Violet', 'Pink', 'Orange'][i] ?? hex,
          description: `A ${hex} swatch`,
          preview: <span className="block h-8 rounded-sm" style={{ backgroundColor: hex }} />
        }))}
        initial="#2cba7a"
        ariaLabel="Swatch"
      />
    </div>
  )
};

/**
 * `layout="wrapped"`: the same radio group as separate boxes that flow onto more lines, for names
 * that may not fit one row. The MCP window's snippet names are the one in the app (`Modals/Mcp`).
 * The frame is 280px, the narrowest panel; the long label wraps inside its box and is not clipped.
 */
export const Wrapped: Story = {
  render: () => (
    <div style={{ width: '100%', maxWidth: 280 }}>
      <Live
        layout="wrapped"
        options={[
          { key: 'claude-code', label: 'Claude Code' },
          { key: 'claude-desktop', label: 'Claude Desktop' },
          { key: 'cursor', label: 'Cursor' },
          { key: 'windsurf', label: 'Windsurf' },
          { key: 'gemini', label: 'Gemini CLI' },
          {
            key: 'long',
            label: 'An assistant with a very long product name that needs a second line'
          }
        ]}
        initial="cursor"
        ariaLabel="Connect from"
      />
    </div>
  )
};

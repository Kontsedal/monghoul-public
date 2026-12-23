import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { AutocompleteInput } from './index';

const meta: Meta<typeof AutocompleteInput> = {
  title: 'Components/AutocompleteInput',
  component: AutocompleteInput,
  parameters: { layout: 'centered' }
};

export default meta;
type Story = StoryObj<typeof AutocompleteInput>;

const fieldOptions = [
  { value: '_id', label: '_id', description: 'ObjectId' },
  { value: 'name', label: 'name', description: 'String' },
  { value: 'email', label: 'email', description: 'String' },
  { value: 'age', label: 'age', description: 'Number' },
  { value: 'address', label: 'address', description: 'Object' },
  { value: 'address.city', label: 'address.city', description: 'String' },
  { value: 'address.state', label: 'address.state', description: 'String' },
  { value: 'createdAt', label: 'createdAt', description: 'Date' },
  { value: 'updatedAt', label: 'updatedAt', description: 'Date' },
  { value: 'tags', label: 'tags', description: 'Array' }
];

export const Default: Story = {
  render: () => {
    const [value, setValue] = useState('');
    return (
      <div style={{ width: 300 }}>
        <AutocompleteInput
          value={value}
          onChange={setValue}
          onSelect={setValue}
          options={fieldOptions}
          placeholder="Type a field name..."
        />
      </div>
    );
  }
};

export const ShowAllOnFocus: Story = {
  render: () => {
    const [value, setValue] = useState('');
    return (
      <div style={{ width: 300 }}>
        <AutocompleteInput
          value={value}
          onChange={setValue}
          onSelect={setValue}
          options={fieldOptions}
          placeholder="Click to see all fields..."
          showAllOnFocus
        />
      </div>
    );
  }
};

/**
 * The keys, on a field with its own `<label>`.
 *
 * Click the field, then press ArrowDown: the list opens on its first option, which gets the hover
 * ground and the primary ring. The arrows move the active option and wrap at the ends, Enter picks
 * it, and Escape or Tab closes the list with no pick. The focus stays in the field, and a screen
 * reader hears the active option through `aria-activedescendant`. The list takes its name from the
 * label, "Group by field".
 */
export const KeyboardChoice: Story = {
  render: () => {
    const [value, setValue] = useState('');
    return (
      <div style={{ width: 300 }}>
        <label htmlFor="story-group-by" className="block text-xs mb-1.5 text-foreground-tertiary">
          Group by field
        </label>
        <AutocompleteInput
          id="story-group-by"
          value={value}
          onChange={setValue}
          onSelect={setValue}
          options={fieldOptions}
          placeholder="Press ArrowDown..."
          showAllOnFocus
        />
      </div>
    );
  }
};

/**
 * A SHORT list on a field near the bottom of the viewport.
 *
 * The stories above cannot show where the list lands. Both are centred and carry ten options, so
 * the panel fills its 256px cap and a position computed for a 256px panel is right by accident.
 * The chart wizard's Value Field is the opposite case: an aggregation result has two fields, and
 * the field sits at the bottom of a scrolled panel.
 *
 * The gap between the panel and the input is the measurement. It is 4px, the gap the component
 * asks for, and nothing else.
 */
export const ShortListNearBottom: Story = {
  render: () => {
    const [value, setValue] = useState('');
    return (
      <div style={{ height: '100vh', display: 'flex', alignItems: 'flex-end' }}>
        <div style={{ width: 300, paddingBottom: 12 }}>
          <AutocompleteInput
            value={value}
            onChange={setValue}
            onSelect={setValue}
            options={[
              { value: '_id', label: '_id', description: 'Text | 5 unique' },
              {
                value: 'revenue',
                label: 'revenue',
                description: 'Numeric | 5 unique | 90282.22-169934.08'
              }
            ]}
            placeholder="Select a numeric field"
            showAllOnFocus
          />
        </div>
      </div>
    );
  },
  parameters: { layout: 'fullscreen' }
};

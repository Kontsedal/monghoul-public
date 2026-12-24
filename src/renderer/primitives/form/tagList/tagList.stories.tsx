import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { TagList } from './index';

const meta: Meta<typeof TagList> = {
  title: 'Components/TagList',
  component: TagList
};

export default meta;
type Story = StoryObj<typeof TagList>;

export const Default: Story = {
  render: () => {
    const [items, setItems] = useState(['_id', 'email', 'createdAt', 'status', 'role']);
    return (
      <div style={{ width: 400 }}>
        <TagList
          items={items}
          onRemove={(item) => setItems((prev) => prev.filter((i) => i !== item))}
        />
      </div>
    );
  }
};

export const ManyTags: Story = {
  render: () => {
    const [items, setItems] = useState([
      'name',
      'email',
      'age',
      'address.city',
      'address.state',
      'address.zip',
      'phone',
      'createdAt',
      'updatedAt',
      'role',
      'department',
      'salary'
    ]);
    return (
      <div style={{ width: 400 }}>
        <TagList
          items={items}
          onRemove={(item) => setItems((prev) => prev.filter((i) => i !== item))}
        />
      </div>
    );
  }
};

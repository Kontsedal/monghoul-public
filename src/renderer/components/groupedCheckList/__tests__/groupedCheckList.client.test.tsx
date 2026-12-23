import {
  GroupedCheckList,
  type GroupedCheckListGroup
} from '@renderer/components/groupedCheckList';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const groups: GroupedCheckListGroup[] = [
  {
    id: 'qw',
    label: 'Query and Write',
    items: [
      { value: 'find', label: 'find' },
      { value: 'insert', label: 'insert' }
    ]
  }
];

afterEach(cleanup);

describe('GroupedCheckList', () => {
  it('calls onToggle with the item value when an item is clicked', () => {
    const onToggle = vi.fn();
    render(
      <GroupedCheckList
        groups={groups}
        selected={new Set()}
        onToggle={onToggle}
        onToggleGroup={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'find' }));
    expect(onToggle).toHaveBeenCalledWith('find');
  });

  it('select-all via the group header toggles the whole group on', () => {
    const onToggleGroup = vi.fn();
    render(
      <GroupedCheckList
        groups={groups}
        selected={new Set()}
        onToggle={vi.fn()}
        onToggleGroup={onToggleGroup}
      />
    );
    // The first checkbox is the group header.
    fireEvent.click(screen.getAllByRole('checkbox')[0]!);
    expect(onToggleGroup).toHaveBeenCalledWith('qw', true);
  });

  it('renders the header as indeterminate when the group is partially selected', () => {
    render(
      <GroupedCheckList
        groups={groups}
        selected={new Set(['find'])}
        onToggle={vi.fn()}
        onToggleGroup={vi.fn()}
      />
    );
    const header = screen.getAllByRole('checkbox')[0] as HTMLInputElement;
    expect(header.indeterminate).toBe(true);
  });

  it('filters items by the search query', () => {
    render(
      <GroupedCheckList
        groups={groups}
        selected={new Set()}
        onToggle={vi.fn()}
        onToggleGroup={vi.fn()}
      />
    );
    fireEvent.change(screen.getByPlaceholderText('Filter actions…'), {
      target: { value: 'ins' }
    });
    expect(screen.queryByRole('checkbox', { name: 'find' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'insert' })).toBeTruthy();
  });
});

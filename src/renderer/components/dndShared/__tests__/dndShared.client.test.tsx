import { DndContext } from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import {
  CompactDragOverlay,
  DropLine,
  RootDropZone,
  SortableFolderRow
} from '@renderer/components/dndShared/index';
import type { SidebarTreeNode } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

// Behavior-level tests for the styled DnD components. They pin the observable contract (folder
// name/count, toggle/rename/remove, root-drop hint) rather than the styling mechanism.
const folder = (over: Partial<SidebarTreeNode> = {}): SidebarTreeNode => ({
  id: 'f1',
  section: 'connections',
  nodeType: 'folder',
  parentId: null,
  sortOrder: 0,
  name: 'My Folder',
  isCollapsed: false,
  itemId: null,
  createdAt: '2026-01-01',
  ...over
});

const withDnd = (ui: ReactElement, items: string[] = ['f1']): ReactElement => (
  <DndContext>
    <SortableContext items={items}>{ui}</SortableContext>
  </DndContext>
);

const baseProps = {
  itemCount: 3,
  isDropTarget: false,
  isDragEnabled: true,
  onToggleCollapse: () => {},
  onRename: () => {},
  onRemove: () => {}
};

describe('DropLine / CompactDragOverlay', () => {
  it('render without crashing', () => {
    const { container: a } = render(<DropLine depth={2} />);
    expect(a.firstChild).toBeInTheDocument();
    const { container: b } = render(<CompactDragOverlay />);
    expect(b.firstChild).toBeInTheDocument();
  });
});

describe('RootDropZone', () => {
  it('shows the hint only when a drag is active', () => {
    const { rerender } = render(
      <DndContext>
        <RootDropZone isDragActive={false} />
      </DndContext>
    );
    expect(screen.queryByText(/Drop here for root level/)).not.toBeInTheDocument();
    rerender(
      <DndContext>
        <RootDropZone isDragActive={true} />
      </DndContext>
    );
    expect(screen.getByText(/Drop here for root level/)).toBeInTheDocument();
  });
});

describe('SortableFolderRow', () => {
  it('renders the folder name', () => {
    render(withDnd(<SortableFolderRow node={folder()} {...baseProps} />));
    expect(screen.getByText('My Folder')).toBeInTheDocument();
  });

  it('shows the item count when collapsed', () => {
    render(withDnd(<SortableFolderRow node={folder({ isCollapsed: true })} {...baseProps} />));
    expect(screen.getByText('(3)')).toBeInTheDocument();
  });

  it('calls onToggleCollapse when the row is clicked', () => {
    const onToggleCollapse = vi.fn();
    render(
      withDnd(
        <SortableFolderRow node={folder()} {...baseProps} onToggleCollapse={onToggleCollapse} />
      )
    );
    fireEvent.click(screen.getByText('My Folder'));
    expect(onToggleCollapse).toHaveBeenCalled();
  });

  it('calls onRemove when the delete button is clicked', () => {
    const onRemove = vi.fn();
    render(withDnd(<SortableFolderRow node={folder()} {...baseProps} onRemove={onRemove} />));
    fireEvent.click(screen.getByTitle('Delete folder'));
    expect(onRemove).toHaveBeenCalled();
  });

  it('enters rename mode when the rename button is clicked', () => {
    render(withDnd(<SortableFolderRow node={folder()} {...baseProps} />));
    fireEvent.click(screen.getByTitle('Rename folder'));
    expect(screen.getByDisplayValue('My Folder')).toBeInTheDocument();
  });
});

/**
 * What `commitRename` decides. The four exits (Enter, blur, Escape, and a name that has not
 * actually changed) do three different things.
 *
 * The guard is `if (trimmed && trimmed !== node.name)`: an empty name is refused because a
 * nameless folder is unclickable in the tree, and an unchanged name is refused because calling
 * `onRename` with it costs a write and an optimistic re-render for nothing. Both failures are
 * silent, and the second only shows up as a spurious entry in the operation log.
 */
describe('SortableFolderRow — leaving rename mode', () => {
  const startRename = (props: Partial<typeof baseProps> = {}) => {
    render(withDnd(<SortableFolderRow node={folder()} {...baseProps} {...props} />));
    fireEvent.click(screen.getByTitle('Rename folder'));
    return screen.getByDisplayValue('My Folder');
  };

  it('commits a new name on Enter and leaves the input', () => {
    const onRename = vi.fn();
    const input = startRename({ onRename });

    fireEvent.change(input, { target: { value: 'Reports' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onRename).toHaveBeenCalledWith('Reports');
    expect(screen.queryByDisplayValue('Reports')).not.toBeInTheDocument();
  });

  it('commits on blur too, so clicking away is not a way to lose the edit', () => {
    const onRename = vi.fn();
    const input = startRename({ onRename });

    fireEvent.change(input, { target: { value: 'Archive' } });
    fireEvent.blur(input);

    expect(onRename).toHaveBeenCalledWith('Archive');
  });

  it('trims the name before committing it', () => {
    // Leading and trailing space in a folder name is invisible in the tree and makes two
    // folders look identical.
    const onRename = vi.fn();
    const input = startRename({ onRename });

    fireEvent.change(input, { target: { value: '  Reports  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onRename).toHaveBeenCalledWith('Reports');
  });

  it('refuses a name that is empty or only whitespace', () => {
    // A folder with no name has nothing to click on in the tree, so the edit is abandoned
    // rather than committed — and the row goes back to the name it had.
    const onRename = vi.fn();
    const input = startRename({ onRename });

    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText('My Folder')).toBeInTheDocument();
  });

  it('does not write when the name comes back unchanged', () => {
    // Opening the rename and pressing Enter is a no-op gesture, and it has to stay one: a
    // write here would show up in the operation log and re-render the tree for nothing.
    const onRename = vi.fn();
    const input = startRename({ onRename });

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onRename).not.toHaveBeenCalled();
  });

  it('compares against the untrimmed original, so re-typing it with spaces is still no change', () => {
    const onRename = vi.fn();
    const input = startRename({ onRename });

    fireEvent.change(input, { target: { value: ' My Folder ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onRename).not.toHaveBeenCalled();
  });

  it('abandons the edit on Escape, keeping the old name', () => {
    const onRename = vi.fn();
    const input = startRename({ onRename });

    fireEvent.change(input, { target: { value: 'Discarded' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText('My Folder')).toBeInTheDocument();
  });

  it('restores the old text, so reopening the rename does not show the discarded one', () => {
    // Escape resets `editValue` as well as closing the input. Without that reset the abandoned
    // name reappears the next time the user opens the rename — and Enter would then commit it.
    const onRename = vi.fn();
    const input = startRename({ onRename });
    fireEvent.change(input, { target: { value: 'Discarded' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    fireEvent.click(screen.getByTitle('Rename folder'));

    expect(screen.getByDisplayValue('My Folder')).toBeInTheDocument();
  });

  it('keeps a keystroke inside the input away from the tree’s own key handling', () => {
    // `e.stopPropagation()` on every key. The sidebar tree listens for arrows and Enter on its
    // container, so without it typing a folder name would also be navigating the tree.
    const onKeyDown = vi.fn();
    render(
      <div onKeyDown={onKeyDown}>
        {withDnd(<SortableFolderRow node={folder()} {...baseProps} />)}
      </div>
    );
    fireEvent.click(screen.getByTitle('Rename folder'));

    fireEvent.keyDown(screen.getByDisplayValue('My Folder'), { key: 'ArrowDown' });

    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it('opens the rename on a double click, not only from the button', () => {
    render(withDnd(<SortableFolderRow node={folder()} {...baseProps} />));

    fireEvent.doubleClick(screen.getByText('My Folder'));

    expect(screen.getByDisplayValue('My Folder')).toBeInTheDocument();
  });
});

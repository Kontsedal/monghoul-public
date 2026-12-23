import type { SnippetsModalController } from '@renderer/features/modals/query/snippetsModal/snippetsModal.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React, { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface DragEndProbe {
  active: { id: string };
  over: { id: string } | null;
}

const mocks = vi.hoisted(() => ({
  onDragEnd: null as ((event: DragEndProbe) => void) | null
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'data-testid': 'modal', 'data-title': title }, children)
}));

vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: ({ value, onChange }: { value: string; onChange: (value: string) => void }) =>
    React.createElement('textarea', {
      'aria-label': 'Snippet code',
      value,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value)
    })
}));

vi.mock('@dnd-kit/core', () => ({
  closestCenter: vi.fn(),
  PointerSensor: class PointerSensor {},
  useSensor: vi.fn(() => 'pointer-sensor'),
  useSensors: vi.fn((...sensors: unknown[]) => sensors),
  DndContext: ({
    children,
    onDragEnd
  }: {
    children: React.ReactNode;
    onDragEnd: (event: DragEndProbe) => void;
  }) => {
    mocks.onDragEnd = onDragEnd;
    return React.createElement('div', { 'data-testid': 'dnd-context' }, children);
  }
}));

vi.mock('@dnd-kit/sortable', () => ({
  verticalListSortingStrategy: vi.fn(),
  SortableContext: ({ children }: { children: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
  useSortable: vi.fn(({ id }: { id: string }) => ({
    attributes: { 'aria-label': `Drag ${id}` },
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: id === 'custom'
  }))
}));

vi.mock('@dnd-kit/utilities', () => ({
  CSS: { Transform: { toString: vi.fn(() => undefined) } }
}));

import { SnippetsModalView } from '@renderer/features/modals/query/snippetsModal/snippetsModal.view';

function makeController(overrides: Partial<SnippetsModalController> = {}): SnippetsModalController {
  return {
    isLoading: false,
    snippets: [],
    selectedId: null,
    selectedSnippet: null,
    editForm: { name: '', description: '', code: '' },
    split: {
      splitContainerRef: createRef<HTMLDivElement>(),
      splitPercent: 40,
      setSplitPercent: vi.fn()
    },
    handleSelect: vi.fn(),
    handleUpdateEditForm: vi.fn(),
    handleAdd: vi.fn(),
    handleRemove: vi.fn(),
    handleSetDefault: vi.fn(),
    handleDragEnd: vi.fn(),
    handleResetToDefaults: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.onDragEnd = null;
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
});

describe('SnippetsModalView', () => {
  it('renders an isolated loading state', () => {
    render(<SnippetsModalView controller={makeController({ isLoading: true })} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Snippets');
    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
  });

  // The hint's `{{collectionName}}` cannot break, so on one line the toolbar would overrun a 280px
  // window. It wraps, and the buttons keep to the right. A scene shows the wrap.
  it('lets the toolbar wrap its buttons under the hint', () => {
    render(<SnippetsModalView controller={makeController()} />);

    const toolbar = screen.getByTestId('snippets-toolbar');
    expect(toolbar.className).toContain('flex-wrap');
    const buttons = screen.getByRole('button', { name: 'Add' }).parentElement!;
    expect(buttons.parentElement).toBe(toolbar);
    expect(buttons.className).toContain('ml-auto');
  });

  it('wires the empty-state toolbar and clamps drag resizing', () => {
    const controller = makeController();
    const { container } = render(<SnippetsModalView controller={controller} />);

    expect(screen.getByText('No snippets. Click "Add" or "Restore Defaults".')).toBeInTheDocument();
    expect(screen.getByText('Select a snippet to edit')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const restore = screen.getByRole('button', { name: 'Restore Defaults' });
    fireEvent.mouseEnter(restore);
    fireEvent.mouseLeave(restore);
    fireEvent.click(restore);
    expect(controller.handleAdd).toHaveBeenCalledOnce();
    expect(controller.handleResetToDefaults).toHaveBeenCalledOnce();

    const splitContainer = controller.split.splitContainerRef.current!;
    vi.spyOn(splitContainer, 'getBoundingClientRect').mockReturnValue({
      width: 400,
      height: 200,
      top: 0,
      left: 0,
      right: 400,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: vi.fn()
    });
    const resizeHandle = container.querySelector('.cursor-col-resize')!;
    fireEvent.mouseDown(resizeHandle, { clientX: 100 });
    expect(document.body.style.cursor).toBe('col-resize');
    fireEvent.mouseMove(document, { clientX: 300 });
    expect(controller.split.setSplitPercent).toHaveBeenCalledWith(55);
    fireEvent.mouseUp(document);
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');

    fireEvent.mouseDown(resizeHandle, { clientX: 100 });
    controller.split.splitContainerRef.current = null;
    fireEvent.mouseMove(document, { clientX: 200 });
    fireEvent.mouseUp(document);
    expect(controller.split.setSplitPercent).toHaveBeenCalledTimes(1);
  });

  // The divider is keyboard-operable, not mouse-only. Each key below is its own branch: break one
  // and exactly one expectation here fails.
  it('moves the splitter from the keyboard, over the same clamp as the drag', () => {
    const controller = makeController();
    render(<SnippetsModalView controller={controller} />);
    const handle = screen.getByRole('separator', { name: 'Resize snippet list' });

    expect(handle).toHaveAttribute('aria-valuenow', '40');
    expect(handle).toHaveAttribute('aria-valuemin', '25');
    expect(handle).toHaveAttribute('aria-valuemax', '55');

    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(controller.split.setSplitPercent).toHaveBeenLastCalledWith(41);
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(controller.split.setSplitPercent).toHaveBeenLastCalledWith(39);
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    expect(controller.split.setSplitPercent).toHaveBeenLastCalledWith(35);
    fireEvent.keyDown(handle, { key: 'Home' });
    expect(controller.split.setSplitPercent).toHaveBeenLastCalledWith(25);
    fireEvent.keyDown(handle, { key: 'End' });
    expect(controller.split.setSplitPercent).toHaveBeenLastCalledWith(55);

    vi.mocked(controller.split.setSplitPercent).mockClear();
    fireEvent.keyDown(handle, { key: 'a' });
    expect(controller.split.setSplitPercent).not.toHaveBeenCalled();
  });

  it('routes row, star, remove, drag, and editor interactions independently', () => {
    const defaultSnippet = {
      id: 'default',
      name: 'Find all',
      description: 'Default query',
      code: 'db.{{collectionName}}.find({})',
      isDefaultQuery: true
    } as never;
    const customSnippet = {
      id: 'custom',
      name: 'Recent orders',
      description: '',
      code: 'db.{{collectionName}}.find({ recent: true })',
      isDefaultQuery: false
    } as never;
    const controller = makeController({
      snippets: [defaultSnippet, customSnippet],
      selectedId: 'default',
      selectedSnippet: defaultSnippet,
      editForm: {
        name: 'Find all',
        description: 'Default query',
        code: 'db.{{collectionName}}.find({})'
      }
    });
    const { container } = render(<SnippetsModalView controller={controller} />);

    expect(screen.getByText('Default Query')).toBeInTheDocument();
    /* By role, not by title: the star marking the default carries `title="Default query"` and
       this fixture's description is the same string, so a bare `getByTitle` matches both. The
       assertion is about the button. */
    expect(screen.getByRole('button', { name: 'Default query' })).toBeInTheDocument();
    expect(screen.queryAllByTitle('Remove')).toHaveLength(1);

    fireEvent.click(screen.getByText('Recent orders'));
    expect(controller.handleSelect).toHaveBeenCalledWith('custom');
    fireEvent.click(screen.getByTitle('Set as default query'));
    expect(controller.handleSetDefault).toHaveBeenCalledWith('custom');
    expect(controller.handleSelect).toHaveBeenCalledTimes(1);
    const remove = screen.getByTitle('Remove');
    fireEvent.mouseEnter(remove);
    fireEvent.mouseLeave(remove);
    fireEvent.click(remove);
    expect(controller.handleRemove).toHaveBeenCalledWith('custom');

    // The drag handle, the star, the name and the delete button are siblings, and the row itself
    // carries no onClick, so clicking the handle cannot select the row. The row's hover is a CSS
    // class rather than a mouse handler, so there is no mouse event to exercise.
    expect(container.querySelectorAll('.group.border-b')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Reorder Recent orders' }));
    expect(controller.handleSelect).toHaveBeenCalledTimes(1);

    mocks.onDragEnd!({ active: { id: 'custom' }, over: { id: 'default' } });
    mocks.onDragEnd!({ active: { id: 'custom' }, over: { id: 'custom' } });
    mocks.onDragEnd!({ active: { id: 'custom' }, over: null });
    expect(controller.handleDragEnd).toHaveBeenCalledOnce();
    expect(controller.handleDragEnd).toHaveBeenCalledWith('custom', 'default');

    // Both fields carry a name of their own, because a placeholder is not one.
    fireEvent.change(screen.getByRole('textbox', { name: 'Snippet name' }), {
      target: { value: 'Everything' }
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Snippet description' }), {
      target: { value: 'Every document' }
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Snippet code' }), {
      target: { value: 'db.items.find({})' }
    });
    expect(controller.handleUpdateEditForm).toHaveBeenNthCalledWith(1, 'name', 'Everything');
    expect(controller.handleUpdateEditForm).toHaveBeenNthCalledWith(
      2,
      'description',
      'Every document'
    );
    expect(controller.handleUpdateEditForm).toHaveBeenNthCalledWith(3, 'code', 'db.items.find({})');
  });
});

import type { SidebarController } from '@renderer/features/sidebar/sidebar.view.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface MenuProbeProps {
  sections: unknown[];
  anchorEl: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  anchorOrigin: unknown;
  transformOrigin: unknown;
  minWidth: number;
  maxHeight?: number;
}

interface TreeProbeProps {
  nodes: unknown[];
  expandedIds: string[];
  onExpandedChange: (ids: string[]) => void;
  onClick: (event: React.MouseEvent, id: string) => void;
  onDoubleClick: (event: React.MouseEvent, id: string) => void;
  onContextMenu: (event: React.MouseEvent, id: string) => void;
  focusedId: string | null;
  activeItemId: string | null;
  styleOptions: unknown;
  sortableIds: string[];
  onRootDragEnd: (activeId: string, overId: string, zone?: never) => void;
  overrideDropZone: (activeId: string, overId: string) => unknown;
}

interface SectionHeaderProbeProps {
  label: string;
  isCollapsed: boolean;
  onToggle: () => void;
  count: number;
  right: React.ReactNode;
}

interface PreviewProbe {
  type: string;
  props: {
    data: unknown;
    anchorRect: DOMRect;
    sidebarRight?: number;
  };
}

const mocks = vi.hoisted(() => ({
  menu: null as MenuProbeProps | null,
  tree: null as TreeProbeProps | null,
  featureIds: [] as string[],
  favorites: null as Record<string, unknown> | null,
  pinned: null as Record<string, unknown> | null,
  noConnections: null as Record<string, unknown> | null,
  sectionHeader: null as SectionHeaderProbeProps | null,
  previews: [] as PreviewProbe[]
}));

vi.mock('@renderer/components/menu', () => ({
  Menu: (props: MenuProbeProps) => {
    mocks.menu = props;
    return React.createElement('div', { 'data-testid': 'context-menu' });
  }
}));

vi.mock('@renderer/components/tree', () => ({
  Tree: (props: TreeProbeProps) => {
    mocks.tree = props;
    return React.createElement('div', { 'data-testid': 'tree' });
  }
}));

vi.mock('@renderer/featureVisibility/featureVisible', () => ({
  FeatureVisible: ({ id, children }: { id: string; children: React.ReactNode }) => {
    mocks.featureIds.push(id);
    return React.createElement(React.Fragment, null, children);
  }
}));

vi.mock('@renderer/features/sidebar/components/collectionPreviewCard', () => {
  const preview = (type: string) => (props: PreviewProbe['props']) => {
    mocks.previews.push({ type, props });
    return React.createElement('div', { 'data-testid': `preview-${type}` });
  };
  return {
    CollectionPreviewCard: preview('collection'),
    ConnectionPreviewCard: preview('connection'),
    DatabasePreviewCard: preview('database'),
    IndexesPreviewCard: preview('indexes'),
    IndexPreviewCard: preview('index'),
    SchemaPreviewCard: preview('schema')
  };
});

vi.mock('@renderer/features/sidebar/components/favoriteQueriesSection', () => ({
  FavoriteQueriesSection: (props: Record<string, unknown>) => {
    mocks.favorites = props;
    return React.createElement('div', { 'data-testid': 'favorites' });
  }
}));

vi.mock('@renderer/features/sidebar/components/noConnections', () => ({
  NoConnections: (props: Record<string, unknown>) => {
    mocks.noConnections = props;
    return React.createElement('div', { 'data-testid': 'no-connections' });
  }
}));

vi.mock('@renderer/features/sidebar/components/pinnedCollectionsSection', () => ({
  PinnedCollectionsSection: (props: Record<string, unknown>) => {
    mocks.pinned = props;
    return React.createElement('div', { 'data-testid': 'pinned' });
  }
}));

vi.mock('@renderer/features/sidebar/components/sectionHeader', () => ({
  SectionHeader: (props: SectionHeaderProbeProps) => {
    mocks.sectionHeader = props;
    return React.createElement(
      'div',
      null,
      React.createElement('button', { type: 'button', onClick: props.onToggle }, props.label),
      props.right
    );
  }
}));

vi.mock('simplebar-react', () => ({
  default: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) =>
    React.createElement('div', props, children)
}));

import { SidebarView } from '@renderer/features/sidebar/sidebar.view';

function makeController(overrides: Partial<SidebarController> = {}): SidebarController {
  return {
    isLoading: false,
    hasConnections: true,
    noConnectionsApi: null,
    sidebarRef: React.createRef<HTMLDivElement>(),
    needsTitleBarTopPadding: false,
    search: {
      term: '',
      visible: false,
      matchCount: 0,
      inputRef: React.createRef<HTMLInputElement>(),
      onSetVisible: vi.fn(),
      onChange: vi.fn(),
      onToggle: vi.fn()
    },
    sections: {
      collapsed: { favorites: false, pinned: false, connections: false },
      onToggle: vi.fn()
    },
    favorites: { searchTerm: 'favorite-search' } as never,
    pinned: { searchTerm: 'pinned-search' } as never,
    tree: {
      nodes: [],
      expandedIds: ['connection:1'],
      onExpandedChange: vi.fn(),
      onClick: vi.fn(),
      onActivate: vi.fn(),
      onDoubleClick: vi.fn(),
      onContextMenu: vi.fn(),
      focusedId: 'connection:1',
      activeItemId: 'connection:1',
      sortableIds: ['connection:1'],
      onDragEnd: vi.fn(),
      overrideDropZone: vi.fn(() => null),
      onMouseOver: vi.fn(),
      onMouseLeave: vi.fn(),
      onKeyboardFocusChange: vi.fn(),
      onRefresh: vi.fn(),
      onRefreshAll: vi.fn(),
      onMenuKey: vi.fn(),
      onCreateFolder: vi.fn(),
      connectionsCount: 1
    },
    contextMenu: {
      sections: [],
      anchor: null,
      isOpen: false,
      focusOnOpen: false,
      onClose: vi.fn()
    },
    preview: {
      hoveredNode: null,
      data: null,
      getSidebarRight: vi.fn(() => 320)
    },
    onAddConnection: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.menu = null;
  mocks.tree = null;
  mocks.featureIds = [];
  mocks.favorites = null;
  mocks.pinned = null;
  mocks.noConnections = null;
  mocks.sectionHeader = null;
  mocks.previews = [];
});

describe('SidebarView', () => {
  /**
   * The sidebar is a labelled `<nav>`, not a `div`: it is the app's navigation region, and a
   * screen reader needs the landmark to jump around by. Pinned because nothing else here would
   * notice a revert: the tag and the label are invisible to every other assertion in this file.
   */
  it('is a labelled navigation landmark', () => {
    render(<SidebarView controller={makeController()} />);
    expect(
      screen.getByRole('navigation', { name: 'Connections and saved queries' })
    ).toBeInTheDocument();
  });

  /**
   * `<main>` when there is nothing to navigate. With no connections the shell renders this
   * component alone, filling the window (`app.view.tsx`, the `hasConnections` false branch),
   * and all it contains is the get-started panel. That is content, not a navigation region,
   * and a `nav` there would leave the first screen with no main-content target in the document.
   */
  it('is the main landmark instead, before the first connection exists', () => {
    render(<SidebarView controller={makeController({ hasConnections: false })} />);

    expect(screen.getByRole('main')).toBeInTheDocument();
    // It is not also a navigation landmark: two landmarks over one region would be as bad as the
    // wrong one.
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('renders only the loading indicator while loading', () => {
    const { container } = render(<SidebarView controller={makeController({ isLoading: true })} />);

    expect(container.querySelector('.animate-spin')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-content')).not.toBeInTheDocument();
  });

  it('forwards the no-connections panel and context menu', () => {
    const controller = makeController({
      hasConnections: false,
      noConnectionsApi: {} as never,
      contextMenu: {
        sections: [{ items: [] }] as never,
        anchor: document.createElement('button'),
        isOpen: true,
        focusOnOpen: false,
        onClose: vi.fn()
      }
    });
    render(<SidebarView controller={controller} />);

    expect(screen.getByTestId('no-connections')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(mocks.noConnections).toMatchObject({
      api: controller.noConnectionsApi,
      onAddConnection: controller.onAddConnection
    });
    expect(mocks.menu).toMatchObject({
      sections: controller.contextMenu.sections,
      anchorEl: controller.contextMenu.anchor,
      open: true,
      minWidth: 160
      // No cap of its own: the menu takes 80% of the window.
    });
    (mocks.noConnections!['onAddConnection'] as () => void)();
    mocks.menu!.onClose();
    expect(controller.onAddConnection).toHaveBeenCalledOnce();
    expect(controller.contextMenu.onClose).toHaveBeenCalledOnce();
  });

  it('wires search, section, folder, add, and tree interactions', () => {
    const controller = makeController({
      needsTitleBarTopPadding: true,
      search: {
        term: 'ord',
        visible: false,
        matchCount: 3,
        inputRef: React.createRef<HTMLInputElement>(),
        onSetVisible: vi.fn(),
        onChange: vi.fn(),
        onToggle: vi.fn()
      }
    });
    render(<SidebarView controller={controller} />);

    const input = screen.getByRole('textbox', { name: 'Filter sidebar items' });
    const blur = vi.spyOn(input, 'blur');
    fireEvent.change(input, { target: { value: 'users' } });
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(controller.search.onChange).toHaveBeenNthCalledWith(1, 'users');
    expect(controller.search.onChange).toHaveBeenNthCalledWith(2, '');
    expect(controller.search.onChange).toHaveBeenNthCalledWith(3, '');
    expect(controller.search.onSetVisible).toHaveBeenNthCalledWith(1, true);
    expect(controller.search.onSetVisible).toHaveBeenNthCalledWith(2, true);
    expect(controller.search.onSetVisible).toHaveBeenNthCalledWith(3, false);
    expect(blur).toHaveBeenCalledOnce();
    expect(screen.getByText('3')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Connections' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create new folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add connection' }));
    expect(controller.sections.onToggle).toHaveBeenCalledWith('connections');
    expect(controller.tree.onCreateFolder).toHaveBeenCalledOnce();
    expect(controller.onAddConnection).toHaveBeenCalledOnce();

    expect(mocks.featureIds).toEqual(['sidebar.favorites', 'sidebar.pinned', 'sidebar.newFolder']);
    expect(mocks.favorites).toEqual(controller.favorites);
    expect(mocks.pinned).toEqual(controller.pinned);
    expect(mocks.tree).toMatchObject({
      expandedIds: ['connection:1'],
      focusedId: 'connection:1',
      activeItemId: 'connection:1',
      sortableIds: ['connection:1'],
      styleOptions: { showIndentGuides: true, stickyHeaders: true }
    });
    const tree = screen.getByTestId('tree').parentElement!;
    fireEvent.mouseOver(tree);
    fireEvent.mouseLeave(tree);
    expect(controller.tree.onMouseOver).toHaveBeenCalledOnce();
    expect(controller.tree.onMouseLeave).toHaveBeenCalledOnce();
    expect(controller.sidebarRef.current).toBe(screen.getByTestId('sidebar-content'));
    expect(screen.getByTestId('sidebar-content').firstElementChild).toHaveClass('h-9');
  });

  it('keeps search visible and hides collapsed controls', () => {
    const search = {
      term: '',
      visible: true,
      matchCount: 0,
      inputRef: React.createRef<HTMLInputElement>(),
      onSetVisible: vi.fn(),
      onChange: vi.fn(),
      onToggle: vi.fn()
    };
    const controller = makeController({
      search,
      sections: {
        collapsed: { favorites: false, pinned: false, connections: true },
        onToggle: vi.fn()
      }
    });
    render(<SidebarView controller={controller} />);

    fireEvent.change(screen.getByRole('textbox', { name: 'Filter sidebar items' }), {
      target: { value: 'orders' }
    });
    expect(search.onChange).toHaveBeenCalledWith('orders');
    expect(search.onSetVisible).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('tree')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidebar-content').firstElementChild).toHaveClass('h-1');
  });

  it('renders each preview-card variant with shared positioning inputs', () => {
    const rect = {
      x: 1,
      y: 2,
      width: 10,
      height: 20,
      top: 2,
      right: 11,
      bottom: 22,
      left: 1,
      toJSON: () => ({})
    } as DOMRect;
    const hoveredNode = { itemId: 'preview', rect };
    const kinds = ['collection', 'database', 'schema', 'indexes', 'index', 'connection'] as const;
    const { rerender } = render(<SidebarView controller={makeController()} />);

    for (const kind of kinds) {
      const data = { kind };
      const controller = makeController({
        preview: {
          hoveredNode,
          data: { type: kind, data } as never,
          getSidebarRight: vi.fn(() => 320)
        }
      });
      rerender(<SidebarView controller={controller} />);
      expect(screen.getByTestId(`preview-${kind}`)).toBeInTheDocument();
      expect(mocks.previews.at(-1)).toEqual({
        type: kind,
        props: { data, anchorRect: rect, sidebarRight: 320 }
      });
      expect(controller.preview.getSidebarRight).toHaveBeenCalledOnce();
    }
  });
});

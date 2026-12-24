import { Button } from '@renderer/primitives/form/button';
import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import {
  MdContentCopy,
  MdDelete,
  MdEdit,
  MdFavorite,
  MdOpenInNew,
  MdRefresh,
  MdStar
} from 'react-icons/md';
import type { MenuItem, MenuSection } from './index';
import { Menu, useContextMenu } from './index';

const meta: Meta<typeof Menu> = {
  title: 'Components/Menu',
  component: Menu,
  parameters: { layout: 'centered' }
};

export default meta;
type Story = StoryObj<typeof Menu>;

const basicItems: MenuItem[] = [
  { id: 'copy', label: 'Copy', icon: <MdContentCopy size={14} />, shortcut: '⌘C' },
  { id: 'edit', label: 'Edit', icon: <MdEdit size={14} />, shortcut: '⌘E' },
  { id: 'open', label: 'Open in New Tab', icon: <MdOpenInNew size={14} /> },
  { id: 'sep1', label: '', separator: true },
  { id: 'refresh', label: 'Refresh', icon: <MdRefresh size={14} />, shortcut: '⌘R' },
  { id: 'sep2', label: '', separator: true },
  { id: 'delete', label: 'Delete', icon: <MdDelete size={14} />, danger: true }
];

function AnchoredMenuDemo({ items, sections }: { items?: MenuItem[]; sections?: MenuSection[] }) {
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [closed, setClosed] = useState(false);
  /**
   * OPEN ON MOUNT, so the story photographs the menu instead of the button that opens it.
   *
   * All five stories in this file render through this component; with `anchorEl` starting `null`,
   * each would show the same closed "Open Menu" control.
   *
   * The anchor is the WRAPPER rather than the button, because `Button` forwards no ref; it hugs
   * the button, so the menu lands where a click would put it. `closed` keeps a manual dismiss
   * from being immediately undone by this callback firing again on re-render.
   */
  const anchorRef = (node: HTMLDivElement | null) => {
    if (node && !anchorEl && !closed) setAnchorEl(node);
  };
  return (
    <div ref={anchorRef}>
      <Button
        variant="secondary"
        onClick={(e) => {
          setClosed(Boolean(anchorEl));
          setAnchorEl(anchorEl ? null : e.currentTarget.parentElement);
        }}
      >
        Open Menu
      </Button>
      <Menu
        items={items}
        sections={sections}
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={() => {
          setClosed(true);
          setAnchorEl(null);
        }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      />
    </div>
  );
}

export const Basic: Story = {
  render: () => <AnchoredMenuDemo items={basicItems} />
};

export const WithSections: Story = {
  render: () => {
    const sections: MenuSection[] = [
      {
        id: 'actions',
        title: 'Tab',
        items: [
          {
            id: 'new-query',
            label: 'New Query Tab',
            icon: <MdOpenInNew size={14} />,
            shortcut: '⌘T'
          },
          { id: 'duplicate', label: 'Duplicate Tab', icon: <MdContentCopy size={14} /> }
        ]
      },
      {
        id: 'favorites',
        title: 'Save for later',
        items: [
          { id: 'favorite', label: 'Add to Favorites', icon: <MdFavorite size={14} /> },
          { id: 'pin', label: 'Pin Collection', icon: <MdStar size={14} /> }
        ]
      },
      {
        id: 'danger',
        title: 'Destructive',
        items: [
          { id: 'drop', label: 'Drop Collection', icon: <MdDelete size={14} />, danger: true }
        ]
      }
    ];
    return <AnchoredMenuDemo sections={sections} />;
  }
};

export const WithActiveItem: Story = {
  render: () => {
    const items: MenuItem[] = [
      { id: 'json', label: 'JSON View', active: true, onClick: () => {} },
      { id: 'table', label: 'Table View', onClick: () => {} },
      { id: 'tree', label: 'Tree View', onClick: () => {} }
    ];
    return <AnchoredMenuDemo items={items} />;
  }
};

/** On-off settings (`checkbox`): a check mark on a row that is on, an empty place on one that is off. */
export const WithCheckboxItems: Story = {
  render: () => {
    const items: MenuItem[] = [
      { id: 'refresh', label: 'Refresh', icon: <MdRefresh size={14} />, onClick: () => {} },
      { id: 'sep', label: '', separator: true },
      { id: 'system', label: 'Show system schemas', checkbox: true, checked: true },
      { id: 'empty', label: 'Show empty tables', checkbox: true, checked: false }
    ];
    return <AnchoredMenuDemo items={items} />;
  }
};

export const WithDisabledItems: Story = {
  render: () => {
    const items: MenuItem[] = [
      { id: 'edit', label: 'Edit Document', icon: <MdEdit size={14} /> },
      { id: 'copy', label: 'Copy Document', icon: <MdContentCopy size={14} /> },
      { id: 'sep', label: '', separator: true },
      {
        id: 'delete',
        label: 'Delete (read-only)',
        icon: <MdDelete size={14} />,
        disabled: true,
        danger: true
      }
    ];
    return <AnchoredMenuDemo items={items} />;
  }
};

/**
 * A disabled row that says why: the reason is its tooltip and its
 * description to a screen reader, and the arrow keys stop on it.
 */
export const WithDisabledReason: Story = {
  render: () => {
    const items: MenuItem[] = [
      { id: 'copy', label: 'Copy Value', icon: <MdContentCopy size={14} /> },
      {
        id: 'edit',
        label: 'Edit Value',
        icon: <MdEdit size={14} />,
        disabled: true,
        disabledReason: 'Run the query again to edit'
      }
    ];
    return <AnchoredMenuDemo items={items} />;
  }
};

export const WithSubmenu: Story = {
  render: () => {
    const items: MenuItem[] = [
      { id: 'copy', label: 'Copy', icon: <MdContentCopy size={14} />, shortcut: '⌘C' },
      {
        id: 'export',
        label: 'Export As...',
        icon: <MdOpenInNew size={14} />,
        children: [
          { id: 'json', label: 'JSON', onClick: () => {} },
          { id: 'csv', label: 'CSV', onClick: () => {} },
          { id: 'xlsx', label: 'Excel (.xlsx)', onClick: () => {} },
          { id: 'sep', label: '', separator: true },
          { id: 'mongodump', label: 'mongodump (BSON)', onClick: () => {} }
        ]
      },
      { id: 'sep', label: '', separator: true },
      { id: 'delete', label: 'Delete', icon: <MdDelete size={14} />, danger: true }
    ];
    return <AnchoredMenuDemo items={items} />;
  }
};

export const ContextMenu: Story = {
  render: () => {
    const ctx = useContextMenu();
    return (
      <div>
        {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: a right-click surface, which is what the story is demonstrating. A context menu has its own keyboard entry point (the context-menu key) that does not go through this handler. */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: as above. */}
        <div
          onContextMenu={(e) => ctx.open(e, null)}
          style={{
            width: 400,
            height: 200,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 8,
            border: '1px dashed var(--color-border)',
            color: 'var(--color-foreground-secondary)',
            fontSize: 13,
            backgroundColor: 'var(--color-background-secondary)'
          }}
        >
          Right-click anywhere in this area
        </div>
        <Menu items={basicItems} position={ctx.position} open={ctx.isOpen} onClose={ctx.close} />
      </div>
    );
  }
};

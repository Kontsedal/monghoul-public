/**
 * `TreeNode.stickyLevel`: a row's place in the sticky stack, by its kind rather than its depth.
 *
 * Depth-based levels fail in the connection tree: a folder is level 0, so inside a folder the
 * folder and the connection stuck and the database scrolled away, and a long collection list lost
 * its database. `treeStickyHeaders.client.test.tsx` pins the stuck-shadow mechanism. This file pins only
 * which rows take `position: sticky`, and where.
 */
import { Tree, type TreeNode } from '@renderer/components/tree/index';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

const ROW_HEIGHT = 24;

/** folder › connection › database › collection, as the sidebar builds it inside a folder. */
const inFolder = (withLevels: boolean): TreeNode[] => [
  {
    id: 'folder:f1',
    label: 'Remote',
    ...(withLevels ? { stickyLevel: null } : {}),
    children: [
      {
        id: 'connection:c1',
        label: 'Production',
        ...(withLevels ? { stickyLevel: 0 as const } : {}),
        children: [
          {
            id: 'db:d1',
            label: 'shop',
            ...(withLevels ? { stickyLevel: 1 as const } : {}),
            children: [{ id: 'collection:x', label: 'orders' }]
          }
        ]
      }
    ]
  }
];

function renderInFolder(withLevels: boolean) {
  render(
    <Tree
      nodes={inFolder(withLevels)}
      expandedIds={['folder:f1', 'connection:c1', 'db:d1']}
      styleOptions={{ stickyHeaders: true, minHeight: ROW_HEIGHT }}
    />
  );
}

const rowStyle = (id: string) => screen.getByTestId(`tree-node-${id}`).style;

describe('Tree — sticky rows by level', () => {
  it('sticks the connection at the top and the database under it, and never the folder', () => {
    renderInFolder(true);

    expect(rowStyle('folder:f1').position).toBe('');
    expect(rowStyle('connection:c1').position).toBe('sticky');
    expect(rowStyle('connection:c1').top).toBe('0px');
    expect(rowStyle('db:d1').position).toBe('sticky');
    expect(rowStyle('db:d1').top).toBe(`${ROW_HEIGHT}px`);
  });

  it('falls back to depth when no row declares a level, which is what lost the database', () => {
    renderInFolder(false);

    expect(rowStyle('folder:f1').position).toBe('sticky');
    expect(rowStyle('connection:c1').position).toBe('sticky');
    expect(rowStyle('db:d1').position).toBe('');
  });
});

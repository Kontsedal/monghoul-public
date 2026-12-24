import { describe, expect, it } from 'bun:test';
import { assertMoveIsAcyclic } from '@sidecar/sidebar/treeCycles';

/**
 * The server-side guard on the sidebar tree. Three write paths share it
 * (`sidebarTree.moveNode`, `sidebarTree.moveAndReorder` via the model, and
 * `sidebarFolders.moveToParent`), so it is worth testing once, here, rather than three times
 * through routers.
 */
describe('assertMoveIsAcyclic', () => {
  /** a → f → g, plus a loose sibling. */
  const NODES = [
    { id: 'root-item', parentId: null },
    { id: 'f', parentId: null },
    { id: 'g', parentId: 'f' },
    { id: 'h', parentId: 'g' },
    { id: 'loose', parentId: null }
  ];

  it('allows a move to the root', () => {
    expect(() => assertMoveIsAcyclic(NODES, 'g', null)).not.toThrow();
  });

  it('allows a move into an unrelated folder', () => {
    expect(() => assertMoveIsAcyclic(NODES, 'loose', 'h')).not.toThrow();
  });

  it('allows a move UP the same branch', () => {
    expect(() => assertMoveIsAcyclic(NODES, 'h', 'f')).not.toThrow();
  });

  it('refuses a folder moved inside itself', () => {
    expect(() => assertMoveIsAcyclic(NODES, 'f', 'f')).toThrow('cannot be moved inside itself');
  });

  it('refuses a folder moved inside its direct child', () => {
    expect(() => assertMoveIsAcyclic(NODES, 'f', 'g')).toThrow(
      'cannot be moved inside one of its own children'
    );
  });

  it('refuses a folder moved inside a distant descendant', () => {
    expect(() => assertMoveIsAcyclic(NODES, 'f', 'h')).toThrow(
      'cannot be moved inside one of its own children'
    );
  });

  it('allows a move naming a parent it has never heard of', () => {
    // Not this function's job to check existence — the write below it will fail its own way.
    expect(() => assertMoveIsAcyclic(NODES, 'f', 'ghost')).not.toThrow();
  });

  /**
   * The visited set. Data written before this guard existed can already hold a loop, and the
   * walk up from the proposed parent would then never reach the root — so the guard itself
   * would be the thing that hangs the sidecar.
   */
  it('returns on a tree that is already cyclic', () => {
    const cyclic = [
      { id: 'a', parentId: 'b' },
      { id: 'b', parentId: 'a' },
      { id: 'outsider', parentId: null }
    ];

    expect(() => assertMoveIsAcyclic(cyclic, 'outsider', 'a')).not.toThrow();
    // And it still catches the loop it was asked about, when the node IS on that path.
    expect(() => assertMoveIsAcyclic(cyclic, 'a', 'b')).toThrow(
      'cannot be moved inside one of its own children'
    );
  });

  it('returns on a self-parented node in the existing data', () => {
    const cyclic = [
      { id: 'self', parentId: 'self' },
      { id: 'outsider', parentId: null }
    ];

    expect(() => assertMoveIsAcyclic(cyclic, 'outsider', 'self')).not.toThrow();
  });
});

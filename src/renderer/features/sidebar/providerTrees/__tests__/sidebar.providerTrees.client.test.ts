import { signal } from '@kontsedal/olas-core';
import {
  createProviderTrees,
  type EngineTree,
  type EngineTreeEntry
} from '@renderer/features/sidebar/providerTrees/sidebar.providerTrees';
import { describe, expect, it, vi } from 'vitest';

/**
 * The engines' tree list: each call asks the entries in order; a status row goes to the tree that
 * knows its connection; a target to the entry that owns it, else to the first; an engine with no
 * tree in this build owns nothing, is never live and says why a reveal shows nothing.
 */

type Target = { type: string; engine?: string; connectionId?: string };
type Locator = { providerId: string };

function tree(name: string, connections: string[], rows: string[]) {
  return {
    roots: signal(new Map(connections.map((id) => [id, `${name} root`]))),
    profileCount: signal(connections.length),
    owns: (rowId: string) => rows.includes(rowId),
    isExpandable: (rowId: string) => rows.includes(rowId),
    refresh: vi.fn((rowId: string) => rows.includes(rowId)),
    targetOf: (rowId: string) => (rows.includes(rowId) ? { type: `${name}Row` } : null),
    isLive: vi.fn((_target: Target) => true),
    profileOf: (id: string) =>
      connections.includes(id) ? { configRevision: 1, name: `${name} ${id}` } : undefined,
    revealOf: vi.fn(async () => ({ open: [name], row: `${name}-row` })),
    loadMore: vi.fn()
  } satisfies EngineTree<Target, Locator, string>;
}

const entry = (
  providerId: string,
  engineTree: ReturnType<typeof tree> | undefined,
  extra: Partial<EngineTreeEntry<Target, Locator, string>> = {}
): EngineTreeEntry<Target, Locator, string> => ({
  providerId,
  tree: engineTree,
  ownsTarget: (target) => target.engine === providerId,
  ...extra
});

describe('the engine tree list', () => {
  it('merges the roots and the counts, and asks each tree in order', () => {
    const a = tree('a', ['c1'], ['a1']);
    const b = tree('b', ['c2', 'c3'], ['b1']);
    const list = createProviderTrees([entry('a', a), entry('b', b)]);
    expect([...list.roots.value.keys()]).toEqual(['c1', 'c2', 'c3']);
    expect(list.profileCount.value).toBe(3);
    expect(list.owns('b1')).toBe(true);
    expect(list.owns('zz')).toBe(false);
    expect(list.targetOf('b1')).toEqual({ type: 'bRow' });
    expect(list.targetOf('zz')).toBeNull();
    expect(list.profileOf('c2')?.name).toBe('b c2');
    expect(list.refresh('b1')).toBe(true);
    expect(a.refresh).toHaveBeenCalledWith('b1');
  });

  it("answers a row's connection from the tree that knows it, also with no target (2.2.0)", () => {
    const a = tree('a', ['c1'], ['a1']);
    const b = {
      ...tree('b', ['c2'], ['b1']),
      connectionOf: (rowId: string) => (rowId === 'b1' ? 'c2' : undefined)
    };
    const list = createProviderTrees([entry('a', a), entry('b', b)]);
    expect(list.connectionOf('b1')).toBe('c2');
    expect(list.connectionOf('a1')).toBeUndefined();
  });

  it('routes a status row by its connection, a target by its owner, else to the first', () => {
    const a = tree('a', ['c1'], []);
    const b = tree('b', ['c2'], []);
    const list = createProviderTrees([entry('a', a), entry('b', b)]);
    list.isLive({ type: 'catalogStatus', connectionId: 'c2' });
    expect(b.isLive).toHaveBeenCalledTimes(1);
    list.isLive({ type: 'bObject', engine: 'b' });
    expect(b.isLive).toHaveBeenCalledTimes(2);
    list.isLive({ type: 'unknown' });
    expect(a.isLive).toHaveBeenCalledTimes(1);
  });

  it('an engine with no tree owns nothing, is never live and says why a reveal shows nothing', async () => {
    const a = tree('a', ['c1'], ['a1']);
    const list = createProviderTrees([
      entry('a', a),
      entry('gone', undefined, { missing: 'This build shows no gone tree.' })
    ]);
    expect(list.isLive({ type: 'goneObject', engine: 'gone' })).toBe(false);
    expect(a.isLive).not.toHaveBeenCalled();
    expect(await list.revealOf('c9', { providerId: 'gone' })).toEqual({
      hidden: 'This build shows no gone tree.'
    });
    // A locator of no listed engine goes to the first tree.
    expect(await list.revealOf('c1', { providerId: 'other' })).toEqual({
      open: ['a'],
      row: 'a-row'
    });
  });

  it('Load more asks every tree that has one', () => {
    const a = tree('a', [], []);
    const { loadMore: _none, ...withoutLoadMore } = tree('b', [], []);
    const list = createProviderTrees([entry('a', a), entry('b', withoutLoadMore as never)]);
    list.loadMore('list-1');
    expect(a.loadMore).toHaveBeenCalledWith('list-1');
  });

  it('an entry row goes to the tree that has entry rows; none other runs it', () => {
    const a = tree('a', [], []);
    const openEntry = vi.fn((rowId: string) => rowId === 'nav:browse');
    const b = { ...tree('b', [], []), openEntry };
    const list = createProviderTrees([entry('a', a), entry('b', b)]);
    expect(list.openEntry('nav:browse')).toBe(true);
    expect(list.openEntry('pr:db0')).toBe(false);
    expect(openEntry.mock.calls).toEqual([['nav:browse'], ['pr:db0']]);
  });
});

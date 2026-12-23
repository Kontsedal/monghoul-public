/**
 * `mergePrivileges` decides what the Roles detail pane says a role can do, and where
 * each action came from. The two facts with teeth:
 *
 * 1. **`effective` is the source of truth for what applies.** `direct` is consulted
 *    only to mark an action inherited. A test that fed the same list as both would
 *    pass whichever way round the implementation had them, so every case below feeds
 *    two DIFFERENT lists.
 * 2. **The resource key is the label**, so two privilege entries for the same resource
 *    merge and `{db: 'x', collection: ''}` is `x.*` rather than `x.`.
 */
import {
  countActions,
  countInherited,
  mergePrivileges,
  resourceLabel
} from '@renderer/features/userManagement/roleDetail';
import type { MongoPrivilege } from '@shared/types';
import { describe, expect, it } from 'vitest';

const priv = (resource: MongoPrivilege['resource'], actions: string[]): MongoPrivilege => ({
  resource,
  actions
});

describe('resourceLabel', () => {
  it('uses the shell db.collection idiom, with * for each wildcard position', () => {
    expect(resourceLabel({ db: 'shop', collection: 'orders' })).toBe('shop.orders');
    expect(resourceLabel({ db: 'shop', collection: '' })).toBe('shop.*');
    expect(resourceLabel({ db: '', collection: 'orders' })).toBe('*.orders');
    expect(resourceLabel({ db: '', collection: '' })).toBe('*.*');
  });

  it('names the two non-namespace resources', () => {
    expect(resourceLabel({ cluster: true })).toBe('cluster');
    expect(resourceLabel({ anyResource: true })).toBe('anyResource');
  });
});

describe('mergePrivileges', () => {
  it('marks an action inherited when it is effective but not direct', () => {
    const merged = mergePrivileges(
      [priv({ db: 'shop', collection: '' }, ['find'])],
      [priv({ db: 'shop', collection: '' }, ['find', 'insert'])]
    );
    expect(merged).toEqual([
      {
        label: 'shop.*',
        actions: [
          { action: 'find', inherited: false },
          { action: 'insert', inherited: true }
        ]
      }
    ]);
  });

  it('marks everything inherited for a role with no direct privileges', () => {
    const merged = mergePrivileges(undefined, [priv({ cluster: true }, ['shutdown'])]);
    expect(merged).toEqual([
      { label: 'cluster', actions: [{ action: 'shutdown', inherited: true }] }
    ]);
  });

  it('drops a resource that is direct-only, because the effective set decides', () => {
    const merged = mergePrivileges(
      [priv({ db: 'gone', collection: '' }, ['find'])],
      [priv({ db: 'shop', collection: '' }, ['find'])]
    );
    expect(merged.map((p) => p.label)).toEqual(['shop.*']);
  });

  it('merges two entries for the same resource and sorts actions', () => {
    const merged = mergePrivileges(
      [priv({ db: 'shop', collection: 'orders' }, ['update'])],
      [
        priv({ db: 'shop', collection: 'orders' }, ['insert']),
        priv({ db: 'shop', collection: 'orders' }, ['find', 'update'])
      ]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.actions).toEqual([
      { action: 'find', inherited: true },
      { action: 'insert', inherited: true },
      { action: 'update', inherited: false }
    ]);
  });

  it('sorts resources by label', () => {
    const merged = mergePrivileges(undefined, [
      priv({ db: 'zoo', collection: '' }, ['find']),
      priv({ cluster: true }, ['shutdown']),
      priv({ db: 'apple', collection: '' }, ['find'])
    ]);
    expect(merged.map((p) => p.label)).toEqual(['apple.*', 'cluster', 'zoo.*']);
  });

  it('returns nothing when the server sent no privileges at all', () => {
    expect(mergePrivileges(undefined, undefined)).toEqual([]);
  });
});

describe('the counts the pane leads with', () => {
  const merged = mergePrivileges(
    [priv({ db: 'shop', collection: '' }, ['find'])],
    [
      priv({ db: 'shop', collection: '' }, ['find', 'insert']),
      priv({ cluster: true }, ['shutdown'])
    ]
  );

  it('counts every action, and separately the inherited ones', () => {
    expect(countActions(merged)).toBe(3);
    expect(countInherited(merged)).toBe(2);
  });
});

import { describe, expect, it } from 'bun:test';
import { TREE_ID_SEPARATOR as RS } from '@shared/tree/treeIdSeparator';
import { isProfileTreeId, profileOfTreeId } from '@sidecar/workspace/uiState/expandedTreeItems';

/** Which saved expansion IDs a profile delete removes. */

describe('isProfileTreeId', () => {
  it('matches the connection row and every row under it, in v1 and later child shapes', () => {
    for (const id of [
      'connection:c1',
      `db:c1${RS}shop`,
      `collection:c1${RS}shop${RS}orders`,
      `collection:c1${RS}shop${RS}orders:indexes`,
      `indexes:collection:c1${RS}shop${RS}orders`,
      `schema:collection:c1${RS}shop${RS}x:schema`,
      `validation:collection:c1${RS}shop${RS}orders`,
      `index:2:collection:c1${RS}shop${RS}orders`,
      // An index row names its index, so any encoded name is one.
      `index:abc:collection:c1${RS}shop${RS}orders`
    ]) {
      expect([id, isProfileTreeId(id, 'c1')]).toEqual([id, true]);
    }
  });

  it('leaves another profile, an ID that starts with the same text, a folder and a bad prefix', () => {
    for (const id of [
      'connection:c10',
      `db:c10${RS}shop`,
      `collection:c2${RS}c1`,
      'b6f0-folder-uuid',
      `indexes:db:c1${RS}shop`,
      `other:collection:c1${RS}shop${RS}orders`,
      `index:%zz:collection:c1${RS}shop${RS}orders`,
      'indexes:connection:c1'
    ]) {
      expect([id, isProfileTreeId(id, 'c1')]).toEqual([id, false]);
    }
  });
});

describe('profileOfTreeId', () => {
  it('names the profile of a row, and nothing for a folder, a bad shape or a value that is not text', () => {
    expect(profileOfTreeId('connection:c1')).toBe('c1');
    expect(profileOfTreeId(`db:c1${RS}shop`)).toBe('c1');
    expect(profileOfTreeId(`schema:collection:c1${RS}shop${RS}orders`)).toBe('c1');
    for (const value of ['b6f0-folder-uuid', `db:${RS}shop`, 'db:c1', 7, null, { id: 'c1' }]) {
      expect([value, profileOfTreeId(value)]).toEqual([value, undefined]);
    }
  });
});

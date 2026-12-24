import { describe, expect, it } from 'bun:test';
import {
  addRuleName,
  changeRuleMode,
  changeTreeVisibility,
  childFilterOf,
  dropEmptyRules,
  hideAllIn,
  isChildVisible,
  normalizeChildFilters,
  removeRuleName,
  ruleAt,
  showAllIn,
  TREE_FILTER_NAMES_MAX,
  type TreeFilter,
  TreeFilterLimitError,
  type TreeVisibilityChange
} from '@shared/tree/treeChildFilters';

/**
 * The tree's child rules: the visibility of a child, and the Hide and Show Again changes of the
 * tree's menu.
 */

const hide = (path: string[], name: string, listed: string[] = []): TreeVisibilityChange => ({
  action: 'hide',
  path,
  name,
  listed
});
const show = (path: string[], name: string): TreeVisibilityChange => ({
  action: 'show',
  path,
  name,
  listed: []
});

describe('isChildVisible', () => {
  it('reads the connection rule for a database, as isVisibleUnderFilter', () => {
    const filter: TreeFilter = { dbFilterMode: 'ignore', filteredDatabases: ['admin'] };
    expect(isChildVisible(filter, [], 'admin')).toBe(false);
    expect(isChildVisible(filter, [], 'app')).toBe(true);
    // An empty allow list is no filter.
    expect(isChildVisible({ dbFilterMode: 'allow', filteredDatabases: [] }, [], 'app')).toBe(true);
  });

  it('a collection shows only when the every-database rule and its database rule show it', () => {
    const filter: TreeFilter = {
      filteredCollections: ['system.profile'],
      childFilters: [{ path: ['app'], mode: 'ignore', names: ['logs'] }]
    };
    expect(isChildVisible(filter, ['app'], 'system.profile')).toBe(false);
    expect(isChildVisible(filter, ['app'], 'logs')).toBe(false);
    expect(isChildVisible(filter, ['app'], 'users')).toBe(true);
    expect(isChildVisible(filter, ['other'], 'logs')).toBe(true);
  });

  it('a rule of a PostgreSQL schema filters that schema only', () => {
    const filter: TreeFilter = {
      childFilters: [{ path: ['db', 'public'], mode: 'allow', names: ['orders'] }]
    };
    expect(isChildVisible(filter, ['db', 'public'], 'orders')).toBe(true);
    expect(isChildVisible(filter, ['db', 'public'], 'audit')).toBe(false);
    expect(isChildVisible(filter, ['db', 'sales'], 'audit')).toBe(true);
    // The every-database rule is MongoDB's, and filters one level only.
    expect(isChildVisible({ filteredCollections: ['x'] }, ['db', 'public'], 'x')).toBe(true);
  });
});

describe('changeTreeVisibility: Hide', () => {
  it('an ignore rule takes the name, and a second Hide changes nothing', () => {
    const once = changeTreeVisibility({}, hide(['app'], 'logs'));
    expect(once.childFilters).toEqual([{ path: ['app'], mode: 'ignore', names: ['logs'] }]);
    expect(changeTreeVisibility(once, hide(['app'], 'logs'))).toBe(once);
  });

  it('the connection rule takes a database, and a missing mode reads as ignore', () => {
    const next = changeTreeVisibility({ filteredDatabases: ['admin'] }, hide([], 'test'));
    expect(next).toEqual({ dbFilterMode: 'ignore', filteredDatabases: ['admin', 'test'] });
  });

  it('an allow rule with names loses the name', () => {
    const filter: TreeFilter = { dbFilterMode: 'allow', filteredDatabases: ['a', 'b'] };
    expect(changeTreeVisibility(filter, hide([], 'a'))).toEqual({
      dbFilterMode: 'allow',
      filteredDatabases: ['b']
    });
  });

  it('the last name of an allow rule becomes an ignore rule of every listed name', () => {
    const filter: TreeFilter = {
      childFilters: [{ path: ['db'], mode: 'allow', names: ['public'] }]
    };
    const next = changeTreeVisibility(filter, hide(['db'], 'public', ['public', 'sales']));
    expect(next.childFilters).toEqual([
      { path: ['db'], mode: 'ignore', names: ['public', 'sales'] }
    ]);
    for (const name of ['public', 'sales']) expect(isChildVisible(next, ['db'], name)).toBe(false);
  });

  it('an empty allow rule is no filter, so a Hide makes it an ignore rule of the name', () => {
    const filter: TreeFilter = { dbFilterMode: 'allow', filteredDatabases: [] };
    expect(changeTreeVisibility(filter, hide([], 'a'))).toEqual({
      dbFilterMode: 'ignore',
      filteredDatabases: ['a']
    });
  });

  it('keeps the other fields and the other rules', () => {
    const filter: TreeFilter = {
      dbFilterMode: 'ignore',
      filteredDatabases: ['admin'],
      filteredCollections: ['x'],
      childFilters: [{ path: ['a'], mode: 'ignore', names: ['one'] }]
    };
    const next = changeTreeVisibility(filter, hide(['b'], 'two'));
    expect(next.filteredDatabases).toEqual(['admin']);
    expect(next.filteredCollections).toEqual(['x']);
    expect(next.childFilters).toEqual([
      { path: ['a'], mode: 'ignore', names: ['one'] },
      { path: ['b'], mode: 'ignore', names: ['two'] }
    ]);
  });

  it('refuses a list over the bound', () => {
    const names = Array.from({ length: TREE_FILTER_NAMES_MAX }, (_, i) => `n${i}`);
    const filter: TreeFilter = { childFilters: [{ path: ['db'], mode: 'ignore', names }] };
    expect(() => changeTreeVisibility(filter, hide(['db'], 'one more'))).toThrow(
      TreeFilterLimitError
    );
  });
});

describe('changeTreeVisibility: Show Again', () => {
  it('an ignore rule loses the name, and a rule left empty is dropped', () => {
    const filter: TreeFilter = {
      childFilters: [{ path: ['app'], mode: 'ignore', names: ['logs'] }]
    };
    expect(changeTreeVisibility(filter, show(['app'], 'logs')).childFilters).toEqual([]);
  });

  it('a non-empty allow rule takes the name', () => {
    const filter: TreeFilter = { dbFilterMode: 'allow', filteredDatabases: ['a'] };
    expect(changeTreeVisibility(filter, show([], 'b')).filteredDatabases).toEqual(['a', 'b']);
  });

  it('a visible name changes nothing', () => {
    const filter: TreeFilter = { filteredDatabases: ['admin'] };
    expect(changeTreeVisibility(filter, show([], 'app'))).toBe(filter);
  });

  it('a collection the every-database rule hides shows again in every database', () => {
    const filter: TreeFilter = {
      collectionFilterMode: 'ignore',
      filteredCollections: ['system.profile', 'tmp'],
      childFilters: [{ path: ['app'], mode: 'ignore', names: ['system.profile'] }]
    };
    const next = changeTreeVisibility(filter, show(['app'], 'system.profile'));
    expect(next.filteredCollections).toEqual(['tmp']);
    expect(next.childFilters).toEqual([]);
    expect(isChildVisible(next, ['app'], 'system.profile')).toBe(true);
    expect(isChildVisible(next, ['other'], 'system.profile')).toBe(true);
  });

  it('an every-database allow rule takes the collection', () => {
    const filter: TreeFilter = { collectionFilterMode: 'allow', filteredCollections: ['users'] };
    const next = changeTreeVisibility(filter, show(['app'], 'orders'));
    expect(next.filteredCollections).toEqual(['users', 'orders']);
  });
});

describe('dropEmptyRules and childFilterOf', () => {
  it('drops a rule with no name in either mode, and finds a rule by its path', () => {
    const rules = dropEmptyRules([
      { path: ['a'], mode: 'ignore', names: [] },
      { path: ['b'], mode: 'allow', names: [] },
      { path: ['c', 's'], mode: 'ignore', names: ['t'] }
    ]);
    expect(rules).toEqual([{ path: ['c', 's'], mode: 'ignore', names: ['t'] }]);
    expect(childFilterOf(rules, ['c', 's'])?.names).toEqual(['t']);
    expect(childFilterOf(rules, ['c'])).toBeUndefined();
  });
});

describe('normalizeChildFilters', () => {
  it('reads an old value with no rules as none', () => {
    expect(normalizeChildFilters(undefined)).toEqual([]);
    expect(normalizeChildFilters('nope')).toEqual([]);
  });

  it('leaves out a bad rule, a duplicate path and a bad name', () => {
    const rules = normalizeChildFilters([
      { path: ['a'], mode: 'ignore', names: ['x', 'x', '', 7] },
      { path: ['a'], mode: 'ignore', names: ['y'] },
      { path: [], mode: 'ignore', names: ['z'] },
      { path: ['a', 'b', 'c'], mode: 'ignore', names: ['z'] },
      { path: ['b'], mode: 'hide', names: ['z'] },
      { path: ['c'], mode: 'allow', names: [] },
      null,
      { path: ['d', 'public'], mode: 'allow', names: ['orders'] }
    ]);
    expect(rules).toEqual([
      { path: ['a'], mode: 'ignore', names: ['x'] },
      { path: ['d', 'public'], mode: 'allow', names: ['orders'] }
    ]);
  });
});

describe("the connection form's tree select", () => {
  const listed = ['a', 'b', 'c'];
  const shown = (filter: TreeFilter, path: string[]) =>
    listed.filter((name) => isChildVisible(filter, path, name));

  it('a mode change keeps the shown children, for the connection and for a container', () => {
    for (const path of [[], ['db']]) {
      const ignore = addRuleName({}, path, 'b');
      expect(shown(ignore, path)).toEqual(['a', 'c']);
      const allow = changeRuleMode(ignore, path, 'allow', listed);
      expect(ruleAt(allow, path)).toEqual({ mode: 'allow', names: ['a', 'c'] });
      expect(shown(allow, path)).toEqual(['a', 'c']);
      const back = changeRuleMode(allow, path, 'ignore', listed);
      expect(ruleAt(back, path)).toEqual({ mode: 'ignore', names: ['b'] });
    }
  });

  it('a mode change drops a name the server does not list', () => {
    const filter = addRuleName(addRuleName({}, ['db'], 'gone'), ['db'], 'b');
    expect(changeRuleMode(filter, ['db'], 'allow', listed).childFilters).toEqual([
      { path: ['db'], mode: 'allow', names: ['a', 'c'] }
    ]);
  });

  it('Show all empties the rule, and Hide all hides every listed child, also from allow', () => {
    const allow: TreeFilter = { childFilters: [{ path: ['db'], mode: 'allow', names: ['a'] }] };
    expect(showAllIn(allow, ['db']).childFilters).toEqual([]);
    const hidden = hideAllIn(allow, ['db'], listed);
    expect(ruleAt(hidden, ['db'])).toEqual({ mode: 'ignore', names: listed });
    expect(shown(hidden, ['db'])).toEqual([]);
    // An ignore rule keeps the names it hid that the server does not list.
    const stale = addRuleName({}, ['db'], 'gone');
    expect(ruleAt(hideAllIn(stale, ['db'], listed), ['db']).names).toEqual(['gone', ...listed]);
  });

  it('a typed name joins the rule once, and a stale name can be removed', () => {
    const once = addRuleName({}, [], 'archive');
    expect(addRuleName(once, [], 'archive')).toBe(once);
    expect(once).toEqual({ dbFilterMode: 'ignore', filteredDatabases: ['archive'] });
    expect(removeRuleName(once, [], 'archive').filteredDatabases).toEqual([]);
    expect(removeRuleName(once, [], 'other')).toBe(once);
  });

  it('refuses a rule over the bound with a message', () => {
    const many = Array.from({ length: TREE_FILTER_NAMES_MAX + 1 }, (_, i) => `n${i}`);
    expect(() => hideAllIn({}, ['db'], many)).toThrow(TreeFilterLimitError);
    expect(() => hideAllIn({}, ['db'], many)).toThrow('at most 1000 names');
  });
});

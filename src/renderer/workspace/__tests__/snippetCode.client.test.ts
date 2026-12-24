/**
 * The two pure snippet projections, lifted out of the deleted `hooks/useSnippets` React hook
 * when `snippets.getAll` flipped to olas. These cases test plain
 * functions, with no `renderHook` and no `vi.mock`, because the input is an argument.
 *
 * The `codeTemplates` fallback is the real one, so an "unloaded" case asserts on the shape of
 * the hardcoded set rather than a stubbed sentinel.
 */

import type { Snippet } from '@renderer/data/queries/snippets';
import { getDefaultCodeFor, getSnippetListFor } from '@renderer/workspace/snippetCode';
import { describe, expect, it } from 'vitest';

const SNIPPETS = [
  {
    id: 's1',
    name: 'Find All',
    description: 'Find all docs',
    code: 'db.collection("{{collectionName}}").find({})',
    order: 0,
    isDefaultQuery: true
  },
  {
    id: 's2',
    name: 'Count',
    description: 'Count docs',
    code: 'db.collection("{{collectionName}}").countDocuments()',
    order: 1,
    isDefaultQuery: false
  }
] as unknown as Snippet[];

describe('getDefaultCodeFor', () => {
  it('returns the default snippet with the collection name interpolated', () => {
    expect(getDefaultCodeFor(SNIPPETS, 'users')).toBe('db.collection("users").find({})');
  });

  it('escapes the name for the string it stands in', () => {
    expect(getDefaultCodeFor(SNIPPETS, 'say "hi"')).toBe('db.collection("say \\"hi\\"").find({})');
  });

  it('falls back to the first snippet when none is marked default', () => {
    const noDefault = SNIPPETS.map((s) => ({ ...s, isDefaultQuery: false })) as Snippet[];
    expect(getDefaultCodeFor(noDefault, 'orders')).toBe('db.collection("orders").find({})');
  });

  it('falls back to codeTemplates when snippets are not loaded', () => {
    expect(getDefaultCodeFor(undefined, 'test')).toContain('test');
  });

  it('falls back to codeTemplates when the snippet list is empty', () => {
    // Empty array → no default snippet, no first snippet → the hardcoded default.
    expect(getDefaultCodeFor([], 'test')).toContain('test');
  });
});

describe('getSnippetListFor', () => {
  it('returns the non-default snippets with the collection name interpolated', () => {
    const list = getSnippetListFor(SNIPPETS, 'users');
    expect(list).toHaveLength(1);
    expect(list[0]!.name).toBe('Count');
    expect(list[0]!.code).toBe('db.collection("users").countDocuments()');
  });

  it('falls back to codeTemplates when snippets are not loaded', () => {
    const list = getSnippetListFor(undefined, 'test');
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((item) => item.code.includes('test'))).toBe(true);
  });
});

describe('getSnippetListFor escapes the name', () => {
  it('in each listed snippet', () => {
    expect(getSnippetListFor(SNIPPETS, 'a"b')[0]!.code).toBe(
      'db.collection("a\\"b").countDocuments()'
    );
  });
});

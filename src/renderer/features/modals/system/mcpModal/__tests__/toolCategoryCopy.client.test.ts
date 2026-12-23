/**
 * The switchboard's copy, checked the way `toolRisk.unit.test.ts` and `toolPresenters.unit.test.ts` check
 * theirs.
 *
 * Completeness is already a COMPILE error: `TOOL_CATEGORY_COPY` is declared
 * `satisfies Record<ToolCategory, …>`, so a category added to the shared list without copy fails
 * `bun run typecheck`. What that cannot catch is copy that exists and is useless: an empty
 * description, a title that is just the id again, or a sentence that leaks the tool names this
 * whole file exists to keep out of the user's way.
 */

import { buildSnippets } from '@renderer/features/modals/system/mcpModal/mcpModal.snippets';
import {
  TOOL_CATEGORY_COPY,
  toolCategoryCopy
} from '@renderer/features/modals/system/mcpModal/toolCategoryCopy';
import { TOOL_CATEGORIES_LIST } from '@shared/mcp/mcpCategories';
import { V1_TOOL_MAP } from '@shared/mcp/mcpToolNames';
import { describe, expect, it } from 'vitest';

const entries = TOOL_CATEGORIES_LIST.map((category) => ({
  category,
  copy: toolCategoryCopy(category)
}));

describe('tool category copy', () => {
  it('covers every category in the shared list', () => {
    const missing = TOOL_CATEGORIES_LIST.filter(
      (category) => !(category in TOOL_CATEGORY_COPY)
    ).sort();

    expect(missing, `tool groups with no copy: ${missing.join(', ')}`).toEqual([]);
  });

  it('describes no category the product does not have', () => {
    const stale = Object.keys(TOOL_CATEGORY_COPY)
      .filter((category) => !(TOOL_CATEGORIES_LIST as readonly string[]).includes(category))
      .sort();

    expect(stale, `copy for tool groups that do not exist: ${stale.join(', ')}`).toEqual([]);
  });

  it('answers a title and a sentence for each', () => {
    for (const { category, copy } of entries) {
      expect(copy.title.trim(), category).not.toBe('');
      expect(copy.description.trim(), category).not.toBe('');
      // A description that does not end in a full stop is a fragment, and fragments read as
      // truncation in a two-line row.
      expect(copy.description.endsWith('.'), `${category} description`).toBe(true);
    }
  });

  /**
   * The whole point. A row reading `clone-data` or `connections-admin` asks the user to know the
   * server's vocabulary before they can decide anything.
   *
   * NOT "the title must differ from the id": `tabs`, `charts` and `sidebar` are already the words
   * a person would use, and renaming them to prove a point would make the section worse. What is
   * forbidden is the SHAPE of an identifier (a hyphen or an underscore in a title) and reusing a
   * compound id verbatim, which is where the jargon actually lives.
   */
  it('never renders an identifier back at the user', () => {
    for (const { category, copy } of entries) {
      expect(copy.title, category).not.toMatch(/[-_]/);
      if (category.includes('-')) expect(copy.title.toLowerCase(), category).not.toBe(category);
    }
  });

  /**
   * Tool names are `snake_case`. `sidecar/mcp/toolInfo/toolCategories.ts`'s `CATEGORY_NOTES` is where naming
   * them is correct: that copy is addressed to the model.
   */
  it('names no tool', () => {
    for (const { category, copy } of entries) {
      expect(`${copy.title} ${copy.description}`, category).not.toMatch(/[a-z]_[a-z]/);
    }
  });

  it('keeps a row readable at two lines', () => {
    for (const { category, copy } of entries) {
      expect(copy.title.length, `${category} title`).toBeLessThanOrEqual(30);
      expect(copy.description.length, `${category} description`).toBeLessThanOrEqual(160);
    }
  });

  /** An older renderer against a newer sidecar shows the id rather than an empty row. */
  it('falls back to the id for a group it has never heard of', () => {
    expect(toolCategoryCopy('added-next-week')).toEqual({
      title: 'added-next-week',
      description: ''
    });
  });
});

/**
 * The 2.0 tool rename: the copy a user reads and the setup snippets an assistant is configured with
 * name no 1.x tool. The three meta tools kept their names.
 */
describe('no 1.x tool name in the settings copy', () => {
  const retired = Object.keys(V1_TOOL_MAP).filter(
    (name) => !['discover_tools', 'enable_tools', 'disable_tools'].includes(name)
  );
  // `String.raw`, so `\b` is a word edge and not a backspace.
  const v1 = new RegExp(String.raw`\b(${retired.join('|')})\b`);

  it('finds a 1.x tool name, so the cases below can fail', () => {
    expect('call execute_query here'.match(v1)?.[0]).toBe('execute_query');
    expect('call query_execute here'.match(v1)).toBeNull();
  });

  it('holds for every group title and sentence', () => {
    for (const { category, copy } of entries) {
      expect(`${copy.title} ${copy.description}`.match(v1)?.[0], category).toBeUndefined();
    }
  });

  it('holds for every setup snippet', () => {
    for (const snippet of buildSnippets('http://127.0.0.1:27320/mcp', 'token')) {
      expect(`${snippet.command} ${snippet.note ?? ''}`.match(v1)?.[0], snippet.id).toBeUndefined();
    }
  });
});

/**
 * The tools the 2.0 upgrade marked for a decision, as the review
 * notice lists them. A pure function of the settings and the categories read, split out of the
 * controller for its size cap.
 */
import { v1SourcesOf } from '@shared/mcp/mcpToolNames';

import type { MCPReviewTool } from './mcpModal.types';

interface CategoryRow {
  blocked: boolean;
  tools: readonly { name: string; summary: string }[];
}

/** Each marked tool with the 1.x tools it includes, its summary and whether its group is off. */
export function reviewToolsOf(
  marked: readonly string[],
  categories: readonly CategoryRow[]
): MCPReviewTool[] {
  return marked.map((name) => {
    const row = categories.find((entry) => entry.tools.some((tool) => tool.name === name));
    return {
      name,
      includes: v1SourcesOf(name),
      summary: row?.tools.find((tool) => tool.name === name)?.summary ?? '',
      groupOff: row?.blocked ?? false
    };
  });
}

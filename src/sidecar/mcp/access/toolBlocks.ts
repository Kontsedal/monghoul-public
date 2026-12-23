/**
 * The one answer to "has the user switched this tool off?".
 *
 * Five readers ask it: the session start (which hides a blocked tool), the call check in
 * `mcpServer.ts`, `discover_tools`, `enable_tools` and the reachable count of
 * `mcp.listPermissionTiers`.
 *
 * The group switch is read first. When the group is off, the answer names the group, because
 * the tool switch's answer tells the assistant that the rest of the group still works, which is
 * then false.
 *
 * A stored name of an essentials or meta tool still blocks that tool: the settings screen offers no
 * switch for those rows, but the server keeps a name that tRPC sends, which keeps the v1 effect.
 *
 * The lists are read with `?? []`. The repository already gives arrays, so the fallback fires only
 * for a settings object from elsewhere; a `TypeError` here would fail every tool call. A stored
 * list that is damaged reads as everything it could block, and the answer then says the switches
 * cannot be read: the user did not decide this block.
 */

import type { ToolCategory } from '../toolInfo/toolCategories';
import { TOOL_CATEGORIES } from '../toolInfo/toolCategories';
import { isToolName } from '../toolInfo/toolNames';
import type { MCPSettingsData as MCPSettings } from './mcpSettingsRepository';

/** Why a tool is off: its own switch, the switch of its group, or a damaged stored list. */
export type ToolBlock =
  { kind: 'tool' } | { kind: 'category'; category: ToolCategory } | { kind: 'unreadable' };

/** The two stored lists the predicate reads, and which of them are damaged. */
export type ToolBlockSettings = Partial<
  Pick<MCPSettings, 'blockedTools' | 'blockedCategories' | 'unreadable'>
>;

export function toolBlockOf(settings: ToolBlockSettings, name: string): ToolBlock | null {
  const block = switchBlockOf(settings, name);
  const damaged = settings.unreadable ?? [];
  if (block && (damaged.includes('blockedTools') || damaged.includes('blockedCategories'))) {
    return { kind: 'unreadable' };
  }
  return block;
}

function switchBlockOf(settings: ToolBlockSettings, name: string): ToolBlock | null {
  const category = isToolName(name) ? TOOL_CATEGORIES[name] : undefined;
  if (category && (settings.blockedCategories ?? []).includes(category)) {
    return { kind: 'category', category };
  }
  if ((settings.blockedTools ?? []).includes(name)) return { kind: 'tool' };
  return null;
}

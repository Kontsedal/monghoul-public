/**
 * Tool category names and the user's block list. Non-essential groups start hidden and
 * `enable_tools` unhides them; a blocked category cannot be unhidden. Not a risk policy.
 * `essentials` and `meta` cannot be blocked.
 */

import type { MCPPermissionTier } from './mcpApprovals';

export const TOOL_CATEGORIES_LIST = [
  'essentials',
  'meta',
  'schema',
  'redis',
  'tabs',
  'panels',
  'windows',
  'charts',
  'connections-admin',
  'pinned',
  'favorites',
  'logs',
  'tasks',
  'clone-data',
  'themes',
  'sidebar',
  'replica'
] as const;

export type ToolCategory = (typeof TOOL_CATEGORIES_LIST)[number];

/** The two nobody may block. See the module header for why each one. */
const UNBLOCKABLE_CATEGORIES: readonly ToolCategory[] = ['essentials', 'meta'];

export function isBlockableCategory(category: string): category is ToolCategory {
  return (
    (TOOL_CATEGORIES_LIST as readonly string[]).includes(category) &&
    !(UNBLOCKABLE_CATEGORIES as readonly string[]).includes(category)
  );
}

/** One switchboard row, built server-side from the real tool map. */
export type MCPCategoryTool = {
  /** The identifier the assistant calls and the audit trail records. Rendered mono, verbatim. */
  name: string;
  risk: 'read' | 'write' | 'destructive';
  /** From `sidecar/mcp/toolInfo/toolSummaries.ts`; a drift test catches an empty one. */
  summary: string;
  /** The user has forbidden this ONE tool, inside a group that is otherwise available. */
  blocked: boolean;
  /** The Permissions row that governs it, or `null` for a read; computed server-side. */
  tier: MCPPermissionTier | null;
};

export type MCPToolCategoryRow = {
  category: ToolCategory;
  toolCount: number;
  /** The group's tools, most dangerous first, sorted server-side. */
  tools: MCPCategoryTool[];
  blocked: boolean;
  /** False for `essentials` and `meta` — the row renders, the control does not. */
  blockable: boolean;
};

/** Destructive first, then write, then read; ties broken by name so the order is total. */
export function compareCategoryTools(a: MCPCategoryTool, b: MCPCategoryTool): number {
  const weight = { destructive: 0, write: 1, read: 2 } as const;
  return weight[a.risk] - weight[b.risk] || a.name.localeCompare(b.name);
}

/** Unknown names are kept, so an older renderer cannot unblock a newer tool. Junk becomes `[]`. */
export function normalizeBlockedTools(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const value of raw) {
    if (typeof value !== 'string' || value === '') continue;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/** Junk becomes `[]` and unknown names drop, so nothing restricts by accident. */
export function normalizeBlockedCategories(raw: unknown): ToolCategory[] {
  if (!Array.isArray(raw)) return [];
  const out: ToolCategory[] = [];
  for (const value of raw) {
    if (typeof value !== 'string' || !isBlockableCategory(value)) continue;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/**
 * The shapes of the two block lists and the tool policy, checked at both doors:
 * `mcp.updateSettings` and the read of the stored columns. Both doors use the same schema, so they
 * cannot disagree on what a valid value is.
 *
 * Each column is one decision. SQL `NULL` means "never set": an install that predates the column.
 * A value that does not match the schema is damaged, and a damaged value reads as the strictest
 * value the column can hold. A damaged block list blocks everything it could block, and a damaged
 * policy puts every row on Ask with no override. A damaged entry is not dropped: dropping an entry
 * of a block list, or an Ask override, would open what it closed.
 *
 * An unknown name is not damage. A blocked name that matches no tool blocks nothing, and an
 * override for an unknown tool decides nothing.
 */
import type { MCPToolPolicy } from '@shared/mcp/mcpApprovals';
import {
  isBlockableCategory,
  normalizeBlockedCategories,
  normalizeBlockedTools,
  TOOL_CATEGORIES_LIST,
  type ToolCategory
} from '@shared/mcp/mcpCategories';
import z from 'zod';
import { TOOL_NAMES } from '../toolInfo/toolNames';

/** A stored column that fails its schema, by the settings field it fills. */
export type MCPUnreadableSetting = 'blockedCategories' | 'blockedTools' | 'toolPolicy';

/** A block list: tool or category names. An empty name names nothing a user could switch off. */
export const blockedNamesSchema = z.array(z.string().min(1));

const decisionSchema = z.enum(['allow', 'ask']);
const overridesSchema = z.record(z.string().min(1), decisionSchema);

/** The tool policy, at both doors. Absent overrides keep the stored ones; empty clears them. */
export const toolPolicySchema = z.strictObject({
  workspace: decisionSchema,
  appDelete: decisionSchema,
  database: decisionSchema,
  toolOverrides: overridesSchema.optional()
});

/** A pre-1.10.0 build's two classes. Only the stored door reads it; `destructive` is both permanent rows. */
const legacyToolPolicySchema = z.strictObject({
  write: decisionSchema,
  destructive: decisionSchema,
  toolOverrides: overridesSchema.optional()
});

/** Every category a user can switch off: what a damaged category list reads as. */
export function everyBlockableCategory(): ToolCategory[] {
  return TOOL_CATEGORIES_LIST.filter((category) => isBlockableCategory(category));
}

/** Every tool, the meta tools included: what a damaged tool list reads as. */
export function everyToolName(): string[] {
  return [...TOOL_NAMES];
}

/** Every row on Ask, with no override: what a damaged policy reads as. */
export function strictestToolPolicy(): MCPToolPolicy {
  return { workspace: 'ask', appDelete: 'ask', database: 'ask' };
}

/** The read of one stored column: absent, a value, or damaged. */
export type StoredRead<T> = { kind: 'absent' } | { kind: 'value'; value: T } | { kind: 'damaged' };

const absent = (raw: unknown) => raw === null || raw === undefined;

export function parseStoredBlockedCategories(raw: unknown): StoredRead<ToolCategory[]> {
  if (absent(raw)) return { kind: 'absent' };
  const parsed = blockedNamesSchema.safeParse(raw);
  // An unknown category name drops here: no tool belongs to it.
  return parsed.success
    ? { kind: 'value', value: normalizeBlockedCategories(parsed.data) }
    : { kind: 'damaged' };
}

export function parseStoredBlockedTools(raw: unknown): StoredRead<string[]> {
  if (absent(raw)) return { kind: 'absent' };
  const parsed = blockedNamesSchema.safeParse(raw);
  return parsed.success
    ? { kind: 'value', value: normalizeBlockedTools(parsed.data) }
    : { kind: 'damaged' };
}

export function parseStoredToolPolicy(raw: unknown): StoredRead<MCPToolPolicy> {
  if (absent(raw)) return { kind: 'absent' };
  const current = toolPolicySchema.safeParse(raw);
  const legacy = current.success ? null : legacyToolPolicySchema.safeParse(raw);
  let policy: MCPToolPolicy;
  if (current.success) {
    const { toolOverrides, ...tiers } = current.data;
    policy = { ...tiers, ...withOverrides(toolOverrides) };
  } else if (legacy?.success) {
    const { write, destructive, toolOverrides } = legacy.data;
    policy = {
      workspace: write,
      appDelete: destructive,
      database: destructive,
      ...withOverrides(toolOverrides)
    };
  } else {
    return { kind: 'damaged' };
  }
  return { kind: 'value', value: policy };
}

/** An empty map is no map: the policy reads the same with or without it. */
function withOverrides(
  overrides: Record<string, 'allow' | 'ask'> | undefined
): Pick<MCPToolPolicy, 'toolOverrides'> {
  return overrides && Object.keys(overrides).length > 0 ? { toolOverrides: overrides } : {};
}

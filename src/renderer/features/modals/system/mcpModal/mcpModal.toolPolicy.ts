/**
 * What the assistant's tools may do: the standing answer of each permission row, the answers of
 * single tools, and the tools and groups that are off.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { mcpPermissionTiersQuery, mcpToolCategoriesQuery } from '@renderer/data/queries/mcp';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { isBlockableCategory } from '@shared/mcp/mcpCategories';
import type { SettingsWriter } from './mcpModal.settingsWrite';
import type { MCPPermissionTier, MCPPolicyDecision, MCPSettings } from './mcpModal.types';

export interface ToolPolicyCollaborators extends SettingsWriter {
  settings: ReadSignal<MCPSettings | undefined>;
}

export function createToolPolicyActions(ctx: Ctx, collaborators: ToolPolicyCollaborators) {
  const { settings, drafted, writeSettings } = collaborators;

  /** One class moves; the rest of the stored policy, `toolOverrides` included, is kept. */
  async function handleSetPolicy(
    tier: MCPPermissionTier,
    decision: MCPPolicyDecision
  ): Promise<void> {
    const current = settings.value;
    if (!current) return;
    const toolPolicy = { ...current.toolPolicy, [tier]: decision };
    if (drafted({ toolPolicy })) return;
    await writeSettings({ toolPolicy });
  }

  /** `null` removes the override; `toolOverrides` is always sent, since absent keeps the map. */
  async function handleSetToolOverride(
    tool: string,
    decision: MCPPolicyDecision | null
  ): Promise<void> {
    const current = settings.value;
    if (!current || tool === '') return;
    const next = { ...(current.toolPolicy.toolOverrides ?? {}) };
    if (decision === null) delete next[tool];
    else next[tool] = decision;
    const toolPolicy = { ...current.toolPolicy, toolOverrides: next };
    if (drafted({ toolPolicy })) return;
    await writeSettings({ toolPolicy });
  }

  /** Every tool back to following its row. One write, and `{}` is what clears them server-side. */
  async function handleClearToolOverrides(): Promise<void> {
    const current = settings.value;
    if (!current) return;
    const toolPolicy = { ...current.toolPolicy, toolOverrides: {} };
    if (drafted({ toolPolicy })) return;
    await writeSettings({ toolPolicy });
  }

  /** Sends the whole list; `essentials` and `meta` have no control. */
  async function handleToggleCategoryBlocked(category: string): Promise<void> {
    if (!settings.value || !isBlockableCategory(category)) return;
    const current = settings.value.blockedCategories ?? [];
    const next = current.includes(category)
      ? current.filter((entry) => entry !== category)
      : [...current, category];
    if (drafted({ blockedCategories: next })) return;
    await writeSettings({ blockedCategories: next });
    // Both: the Permissions rows count REACHABLE tools, so a block changes their numbers.
    await Promise.all([
      bindFor(ctx.deps.trpc, mcpToolCategoriesQuery).invalidate(),
      bindFor(ctx.deps.trpc, mcpPermissionTiersQuery).invalidate()
    ]);
  }

  /** The whole list is sent; an unknown name blocks nothing. */
  async function handleToggleToolBlocked(tool: string): Promise<void> {
    if (!settings.value || tool === '') return;
    const current = settings.value.blockedTools ?? [];
    const next = current.includes(tool)
      ? current.filter((entry) => entry !== tool)
      : [...current, tool];
    if (drafted({ blockedTools: next })) return;
    await writeSettings({ blockedTools: next });
    // Both: the Permissions rows count REACHABLE tools, so a block changes their numbers.
    await Promise.all([
      bindFor(ctx.deps.trpc, mcpToolCategoriesQuery).invalidate(),
      bindFor(ctx.deps.trpc, mcpPermissionTiersQuery).invalidate()
    ]);
  }

  /** Turn on unblocks and clears the mark; Keep off clears it. One write each. */
  async function decideReviewedTool(tool: string, turnOn: boolean): Promise<void> {
    const current = settings.value;
    if (!current) return;
    const toolsToReview = (current.toolsToReview ?? []).filter((entry) => entry !== tool);
    const change = turnOn
      ? {
          blockedTools: (current.blockedTools ?? []).filter((entry) => entry !== tool),
          toolsToReview
        }
      : { toolsToReview };
    if (drafted(change)) return;
    await writeSettings(change);
    await Promise.all([
      bindFor(ctx.deps.trpc, mcpToolCategoriesQuery).invalidate(),
      bindFor(ctx.deps.trpc, mcpPermissionTiersQuery).invalidate()
    ]);
  }

  return {
    handleSetPolicy,
    handleSetToolOverride,
    handleClearToolOverrides,
    handleToggleCategoryBlocked,
    handleToggleToolBlocked,
    handleTurnOnReviewedTool: (tool: string) => decideReviewedTool(tool, true),
    handleKeepOffReviewedTool: (tool: string) => decideReviewedTool(tool, false)
  };
}

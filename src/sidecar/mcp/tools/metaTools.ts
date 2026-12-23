import type {
  McpServer as MCPServer,
  RegisteredTool
} from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MCPSettingsManager } from '../access/mcpSettings';
import { toolBlockOf } from '../access/toolBlocks';
import {
  CATEGORY_NOTES,
  deriveToolSummary,
  TOOL_CATEGORIES,
  type ToolCategory
} from '../toolInfo/toolCategories';
import { isToolName, TOOL_NAMES } from '../toolInfo/toolNames';

export function registerMetaTools(
  server: MCPServer,
  ctx: {
    toolHandles: Map<string, RegisteredTool>;
    exposeAllTools: boolean;
    /** Read per call: a block must take effect on the next call, not the next restart. */
    mcpSettings: MCPSettingsManager;
  }
) {
  const { toolHandles, exposeAllTools } = ctx;

  server.tool(
    'discover_tools',
    'List hidden Monghoul tools grouped by category, each with a one-line summary. Use names or category labels with enable_tools to load them. By default only ~10 essential tools are exposed to save context.',
    {
      category: z
        .string()
        .optional()
        .describe('Filter to a single category. Omit to list every hidden category.'),
      includeEnabled: z
        .boolean()
        .optional()
        .describe('Include already-enabled tools in the catalog (default false).')
    },
    async ({ category, includeEnabled }) => {
      // A blocked category, or a tool that cannot be enabled, is not "hidden, ask for it": it is
      // not on offer. Listing it would spend the model's next turn on an `enable_tools` call that
      // is refused by construction.
      const settings = ctx.mcpSettings.get();
      const byCategory: Record<string, Array<{ name: string; summary: string }>> = {};
      for (const name of TOOL_NAMES) {
        const cat = TOOL_CATEGORIES[name];
        if (cat === 'essentials' || cat === 'meta') continue;
        if (toolBlockOf(settings, name)) continue;
        if (category && cat !== category) continue;
        const handle = toolHandles.get(name);
        if (!handle) continue;
        if (!includeEnabled && handle.enabled) continue;
        let bucket = byCategory[cat];
        if (!bucket) {
          bucket = [];
          byCategory[cat] = bucket;
        }
        bucket.push({ name, summary: deriveToolSummary(handle.description) });
      }
      const result = {
        categories: byCategory,
        tip: exposeAllTools
          ? 'All tools are already exposed (MONGHOUL_MCP_EXPOSE_ALL) — call any of them directly; no enable step is needed.'
          : "enable_tools({ categories: ['charts'] }) or enable_tools({ tools: ['chart_set'] }) loads tools — they become callable on your next turn. enable_tools({ categories: ['*'] }) loads everything."
      };
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    'enable_tools',
    'Enable previously hidden Monghoul tools so they appear in tools/list. Pass `categories` (loads every tool in a category), `tools` (specific names), or both. Use "*" as a category to enable everything. Returns the list of enabled tools plus per-category workflow tips.',
    {
      categories: z
        .array(z.string())
        .optional()
        .describe(
          'Category names to enable (e.g. ["charts", "tabs"]). "*" enables every category.'
        ),
      tools: z.array(z.string()).optional().describe('Specific tool names to enable.')
    },
    async ({ categories, tools }) => {
      const wildcard = categories?.includes('*') ?? false;
      const wantedCategories = new Set<string>(wildcard ? [] : (categories ?? []));
      const wantedTools = new Set<string>(tools ?? []);

      const enabled: string[] = [];
      const notes: Record<string, string> = {};
      const unknown: string[] = [];

      for (const requested of wantedTools) {
        if (!isToolName(requested)) unknown.push(requested);
      }
      for (const requested of wantedCategories) {
        if (!Object.values(TOOL_CATEGORIES).includes(requested as ToolCategory)) {
          unknown.push(requested);
        }
      }

      const enableSettings = ctx.mcpSettings.get();
      /** Named back to the model so it stops asking, rather than silently getting fewer tools. */
      const refused: string[] = [];
      /** The per-tool half, reported separately: the rest of its group is still available. */
      const refusedTools: string[] = [];
      let switchesUnreadable = false;

      for (const name of TOOL_NAMES) {
        const cat = TOOL_CATEGORIES[name];
        if (cat === 'essentials' || cat === 'meta') continue;
        const matches = wildcard || wantedCategories.has(cat) || wantedTools.has(name);
        if (!matches) continue;
        // The user's standing answer wins over the model's request — including over `'*'`, which
        // is the call this exists to bound. Enabling anyway would only defer the refusal to the
        // per-call check in `mcpServer.ts`, one confusing turn later.
        const block = toolBlockOf(enableSettings, name);
        if (block?.kind === 'unreadable') {
          switchesUnreadable = true;
          continue;
        }
        if (block?.kind === 'tool') {
          if (!refusedTools.includes(name)) refusedTools.push(name);
          continue;
        }
        if (block) {
          if (!refused.includes(block.category)) refused.push(block.category);
          continue;
        }
        const handle = toolHandles.get(name);
        if (!handle || handle.enabled) continue;
        handle.enable();
        enabled.push(name);
        const note = CATEGORY_NOTES[cat];
        if (note && !(cat in notes)) notes[cat] = note;
      }

      const result = {
        enabled,
        notes,
        ...(unknown.length ? { unknown } : {}),
        ...(refused.length
          ? {
              blocked: refused,
              blockedMessage:
                "The user has blocked these categories in Monghoul's AI Access settings. Do not retry — ask them if you believe you need one."
            }
          : {}),
        ...(refusedTools.length
          ? {
              blockedTools: refusedTools,
              blockedToolsMessage:
                "The user has switched these individual tools off in Monghoul's AI Access settings. The rest of their groups still work. Do not retry — ask them if you believe you need one."
            }
          : {}),
        ...(switchesUnreadable
          ? {
              switchesUnreadable: true,
              switchesUnreadableMessage:
                "Monghoul cannot read the user's saved tool switches, so it refuses every tool they could switch off. Do not retry. Ask the user to open AI Access in Monghoul and save the tool switches again."
            }
          : {}),
        tip: enabled.length
          ? 'New tools are visible now — call them on your next turn.'
          : exposeAllTools
            ? 'All tools are already exposed (MONGHOUL_MCP_EXPOSE_ALL) — everything is callable.'
            : 'Nothing matched. Call discover_tools to see what is available.'
      };
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    'disable_tools',
    'Hide previously enabled Monghoul tools to free context. Pass `categories`, specific `tools`, or `{ allOptional: true }` to reset back to essentials only.',
    {
      categories: z.array(z.string()).optional().describe('Category names to disable.'),
      tools: z.array(z.string()).optional().describe('Specific tool names to disable.'),
      allOptional: z
        .boolean()
        .optional()
        .describe('Disable every non-essential, non-meta tool. Ignores the other fields.')
    },
    async ({ categories, tools, allOptional }) => {
      // In eager mode every tool is in the client's connect-time snapshot.
      // Disabling here would make the server reject a tool the client still
      // believes exists, so refuse and keep the surface consistent.
      if (exposeAllTools) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                disabled: [],
                note: 'MONGHOUL_MCP_EXPOSE_ALL is set — all tools are exposed eagerly and cannot be hidden in this mode.'
              })
            }
          ]
        };
      }
      const wantedCategories = new Set<string>(categories ?? []);
      const wantedTools = new Set<string>(tools ?? []);
      const disabled: string[] = [];

      for (const [name, cat] of Object.entries(TOOL_CATEGORIES)) {
        if (cat === 'essentials' || cat === 'meta') continue;
        const matches = allOptional || wantedCategories.has(cat) || wantedTools.has(name);
        if (!matches) continue;
        const handle = toolHandles.get(name);
        if (!handle?.enabled) continue;
        handle.disable();
        disabled.push(name);
      }
      return { content: [{ type: 'text', text: JSON.stringify({ disabled }) }] };
    }
  );
}

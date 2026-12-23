import {
  MCP_PERMISSION_TIERS,
  type MCPPermissionTier,
  type MCPPermissionTierRow
} from '@shared/mcp/mcpApprovals';
import {
  compareCategoryTools,
  isBlockableCategory,
  type MCPToolCategoryRow,
  normalizeBlockedCategories,
  normalizeBlockedTools,
  TOOL_CATEGORIES_LIST,
  type ToolCategory
} from '@shared/mcp/mcpCategories';
import { isConnectionAllowed, isDatabaseAllowed } from '@shared/mcp/mcpScope';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { getTelemetry, TelemetryEvents } from '../telemetry';
import { procedure, router } from '../trpc';
import { mcpScopeInputSchema } from './access/mcpScopeSchema';
import type { MCPSettingsManager } from './access/mcpSettings';
import { blockedNamesSchema, toolPolicySchema } from './access/mcpSettingsSchema';
import { forgetToolTrust } from './access/sessionTrust';
import { toolBlockOf } from './access/toolBlocks';
import type { MCPActivityModel } from './activity/mcpActivityModel';
import type { ApprovalBroker } from './approval/approvalContract';
import { TOOL_CATEGORIES } from './toolInfo/toolCategories';
import { TOOL_NAMES } from './toolInfo/toolNames';
import { TOOL_RISK } from './toolInfo/toolRisk';
import { toolSummary } from './toolInfo/toolSummaries';
import { tierOf } from './toolInfo/toolTouches';
import type { MCPServerState } from './transport/mcpHttpHost';
import { getActiveSessionCount, listActiveSessions } from './transport/mcpSessionRegistry';

const activityFilterSchema = z
  .object({
    type: z.enum(['session_init', 'tool_call']).optional(),
    toolName: z.string().optional(),
    outcome: z
      .enum(['success', 'error', 'denied_scope', 'rejected', 'expired', 'unknown', 'pending'])
      .optional(),
    riskClass: z.enum(['read', 'write', 'destructive']).optional(),
    connectionId: z.string().optional(),
    sessionId: z.string().optional(),
    clientName: z.string().optional(),
    operationLogId: z.string().optional(),
    searchQuery: z.string().optional(),
    startDate: z.date().optional(),
    endDate: z.date().optional(),
    limit: z.number().min(1).max(1000).optional(),
    offset: z.number().min(0).optional()
  })
  .optional();

export interface MCPDeps {
  approvalBroker: ApprovalBroker;
  mcpSettings: MCPSettingsManager;
  /** The same instance the MCP tools write through — see `app.ts`. */
  mcpActivityModel: MCPActivityModel;
  getMCPUrl: () => string;
  getMCPPort: () => number | null;
  /** The server as the host knows it; absent or `undefined`, it is read from the port and `enabled`. */
  getMCPServerState?: () => MCPServerState | undefined;
  /** Awaited: the reply includes `getMCPUrl()`, and the transport loads asynchronously. */
  onSettingsChange?: () => void | Promise<void>;
}

export function createMCPRouter(deps: MCPDeps) {
  const { approvalBroker, mcpSettings, mcpActivityModel, getMCPUrl, getMCPPort, onSettingsChange } =
    deps;

  /**
   * What every settings answer says of the server. The screens read `server`, so a server that
   * could not bind never shows as starting or running.
   */
  function serverFacts(enabled: boolean) {
    const port = getMCPPort();
    const server: MCPServerState =
      deps.getMCPServerState?.() ??
      (port !== null
        ? { state: 'running', port }
        : enabled
          ? { state: 'starting' }
          : { state: 'off' });
    return {
      activePort: server.state === 'running' ? server.port : null,
      url: server.state === 'running' ? getMCPUrl() : '',
      server,
      activeSessions: getActiveSessionCount(),
      activeClients: listActiveSessions()
    };
  }

  return router({
    getSettings: procedure.query(() => {
      const settings = mcpSettings.get();
      return { ...settings, ...serverFacts(settings.enabled) };
    }),

    /**
     * Starts the server again with the stored settings: the Retry of a server that could not
     * bind. It changes no setting, so `enabled` stays the user's choice.
     */
    restartServer: procedure.mutation(async () => {
      await onSettingsChange?.();
      const settings = mcpSettings.get();
      return { ...settings, ...serverFacts(settings.enabled) };
    }),

    updateSettings: procedure
      .input(
        z.object({
          enabled: z.boolean().optional(),
          toolPolicy: toolPolicySchema.optional(),
          activityArgsMode: z.enum(['metadata', 'summary', 'full']).optional(),
          // The schema the stored column is read with. An unknown category name drops after the
          // check: no tool belongs to it. A non-string entry refuses the whole write.
          blockedCategories: blockedNamesSchema
            .optional()
            .transform((value) =>
              value === undefined ? undefined : normalizeBlockedCategories(value)
            ),
          // An unknown tool NAME survives here, because the tool list changes every release and an
          // older renderer writing back what it read must not un-forbid something it never knew.
          blockedTools: blockedNamesSchema
            .optional()
            .transform((value) => (value === undefined ? undefined : normalizeBlockedTools(value))),
          // The tools the rewrite of the v1 tool switches left for the user to decide. The AI
          // Access notice clears one when the user decides. Turning a tool on removes it from
          // both lists.
          toolsToReview: z.array(z.string()).optional(),
          port: z.number().min(1024).max(65535).nullable().optional(),
          // The schema the stored column is read with: the two doors agree on a valid entry.
          scope: mcpScopeInputSchema.optional(),
          skipQueryTabs: z.boolean().optional()
        })
      )
      .mutation(async (req) => {
        // BEFORE the save and before the restart: turning MCP off has to settle the AI's side of
        // every outstanding decision, and the transport is about to stop answering — an approval
        // left pending would hold a card up over a server nobody can reach.
        if (req.input.enabled === false) {
          await approvalBroker.expireAll('mcp_disabled');
        }

        const before = mcpSettings.get().toolPolicy;
        const updated = await mcpSettings.save(req.input);
        // A tool whose row or override changed asks again at once, though the session trusts it.
        if (req.input.toolPolicy !== undefined) {
          const after = updated.toolPolicy;
          forgetToolTrust((tool) => {
            const tier = tierOf(tool);
            return (
              before.toolOverrides?.[tool] !== after.toolOverrides?.[tool] ||
              (tier !== null && before[tier] !== after[tier])
            );
          });
        }
        // A narrower scope invalidates the pending requests it no longer allows: their authority
        // is revoked, not suspended until the scope widens again.
        if (req.input.scope !== undefined) {
          const scope = updated.scope;
          await approvalBroker.rejectOutsideScope(
            (connectionId, dbName) =>
              isConnectionAllowed(scope, connectionId) &&
              isDatabaseAllowed(scope, connectionId, dbName)
          );
        }
        // A tool or group switched off revokes its waiting requests the same way.
        if (req.input.blockedTools !== undefined || req.input.blockedCategories !== undefined) {
          await approvalBroker.rejectBlocked((tool) => toolBlockOf(updated, tool) !== null);
        }
        if (req.input.enabled !== undefined) {
          getTelemetry().track(TelemetryEvents.MCP_TOGGLED, { enabled: req.input.enabled });
        }
        // Only the listener's own two inputs restart the HTTP server — the tool policy, the args
        // mode and the scope are read per tool call off the shared settings manager, so restarting
        // for them would drop every connected client's session.
        if (req.input.enabled !== undefined || req.input.port !== undefined) {
          await onSettingsChange?.();
        }
        return { ...updated, ...serverFacts(updated.enabled) };
      }),

    /**
     * Computed from `TOOL_CATEGORIES` and `TOOL_RISK`, so a new tool joins with no renderer change.
     */
    listToolCategories: procedure.query((): MCPToolCategoryRow[] => {
      const settings = mcpSettings.get();
      const blocked = new Set<string>(settings.blockedCategories);
      const blockedTools = new Set<string>(settings.blockedTools);
      const rows = new Map<ToolCategory, MCPToolCategoryRow>();

      for (const tool of TOOL_NAMES) {
        const category = TOOL_CATEGORIES[tool];
        let row = rows.get(category);
        if (!row) {
          row = {
            category,
            toolCount: 0,
            tools: [],
            blocked: blocked.has(category),
            blockable: isBlockableCategory(category)
          };
          rows.set(category, row);
        }
        row.toolCount += 1;
        const risk = TOOL_RISK[tool];
        // The names themselves, for a group the user has opened. Built from the same walk as the
        // count, so a group can never list a different number of tools than it claims to hold.
        if (risk) {
          row.tools.push({
            name: tool,
            risk,
            summary: toolSummary(tool) ?? '',
            blocked: blockedTools.has(tool),
            // Which Permissions row governs it, so the switchboard can show what a tool inherits
            // beside the per-tool override. `null` for a read — never gated, nothing to override.
            tier: tierOf(tool)
          });
        }
      }

      for (const row of rows.values()) row.tools.sort(compareCategoryTools);

      // Declaration order, so the list reads the way the categories were designed rather than
      // however `Object.entries` happened to walk the tool map.
      return TOOL_CATEGORIES_LIST.map((category) => rows.get(category)).filter(
        (row): row is MCPToolCategoryRow => row !== undefined
      );
    }),

    /** Computed from `TOOL_RISK` and `TOOL_TOUCHES`. */
    listPermissionTiers: procedure.query((): MCPPermissionTierRow[] => {
      /* Reachable tools only, so switching groups off moves the count shown beside it. */
      const settings = mcpSettings.get();

      const counts = new Map<MCPPermissionTier, number>();
      for (const tool of TOOL_NAMES) {
        const tier = tierOf(tool);
        if (!tier) continue;
        if (toolBlockOf(settings, tool)) continue;
        counts.set(tier, (counts.get(tier) ?? 0) + 1);
      }
      return MCP_PERMISSION_TIERS.map((tier) => ({ tier, toolCount: counts.get(tier) ?? 0 }));
    }),

    regenerateToken: procedure.mutation(async () => {
      const token = await mcpSettings.regenerateToken();
      const settings = mcpSettings.get();
      return { ...settings, token, ...serverFacts(settings.enabled) };
    }),

    listPendingApprovals: procedure.query(() => approvalBroker.listPending()),

    /** `applied: false` for a stale click is an ordinary outcome, not an error. */
    resolveApproval: procedure
      .input(
        z.object({
          approvalId: z.string(),
          decision: z.enum(['approved', 'rejected']),
          /**
           * "Stop asking this session". The broker grants it with the approval itself, so a
           * click that changes nothing grants nothing. A rejection ignores it: a standing denial
           * is what the blocked-category list and the per-tool policy are for.
           */
          trustForSession: z.boolean().optional()
        })
      )
      .mutation((req) =>
        approvalBroker.resolve(req.input.approvalId, req.input.decision, 'user', {
          trustForSession: req.input.trustForSession === true
        })
      ),

    /** Decline every waiting approval at once. */
    rejectAllApprovals: procedure.mutation(() => approvalBroker.rejectAll()),

    getActivity: procedure
      .input(activityFilterSchema)
      .query((req) => mcpActivityModel.list(req.input)),

    getActivityById: procedure.input(z.string()).query(async (req) => {
      const entry = await mcpActivityModel.getById(req.input);
      if (!entry)
        throw new TRPCError({ code: 'NOT_FOUND', message: `MCP activity ${req.input} not found` });
      return entry;
    }),

    activityCount: procedure
      .input(activityFilterSchema)
      .query((req) => mcpActivityModel.count(req.input)),

    activityDistinctTools: procedure
      .input(activityFilterSchema)
      .query((req) => mcpActivityModel.distinctTools(req.input)),

    activityDistinctClients: procedure
      .input(activityFilterSchema)
      .query((req) => mcpActivityModel.distinctClients(req.input)),

    /** Only the user can do this — no MCP tool erases the AI's own audit trail. */
    clearActivity: procedure.mutation(async () => {
      await mcpActivityModel.clear();
      return { success: true };
    }),

    activityStorageSize: procedure.query(() => mcpActivityModel.getStorageSize())
  });
}

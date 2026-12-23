/**
 * The MCP settings modal over `mcp.getSettings`, shared with the footer pill.
 *
 * With the server off, the modal is a setup: every choice goes into `draft`, nothing is written,
 * and Start sends the draft with `enabled: true` as one settings write. Closing drops the draft.
 * With the server on, each change is written at once. A failed write toasts and snaps back, and
 * the access scope is optimistic through `pendingScope`.
 */

import {
  computed,
  createMutation,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { cachedResourcesQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { cachedSqlDatabasesQuery } from '@renderer/data/queries/catalog/sqlCachedObjects';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import {
  mcpPermissionTiersQuery,
  mcpSettingsQuery,
  mcpToolCategoriesQuery
} from '@renderer/data/queries/mcp';
import { bindFor } from '@renderer/data/queries/rootQueries';
import {
  coveredModalKey,
  recallCoveredState,
  rememberCoveredState
} from '@renderer/workspace/modals/coveredModalMemory';
import { effectiveDecision } from '@shared/mcp/mcpApprovals';
import { denyAllMCPScope, type MCPScope, pruneScopeToKnownDatabases } from '@shared/mcp/mcpScope';
import { MCP_MIGRATION_GUIDE_URL } from '@shared/mcp/mcpToolNames';
import { reviewToolsOf } from './mcpModal.review';
import { createScopeEditor } from './mcpModal.scopeEditor';
import type { MCPSettingsWrite, SetupDraft } from './mcpModal.settingsWrite';
import { buildSnippets } from './mcpModal.snippets';
import { createToolPolicyActions } from './mcpModal.toolPolicy';
import type {
  MCPActivityArgsMode,
  MCPModalControllerProps,
  MCPReviewTool,
  MCPSettings,
  MCPSnippet
} from './mcpModal.types';

/** How long the "copied!" tick stays on. */
const COPIED_RESET_MS = 2000;

const MIN_PORT = 1024;
const MAX_PORT = 65535;

/** Kept while AI Activity covers the modal; a scope write in flight is not. */
interface McpModalPlace {
  activeSnippet: string;
  expandedScopeConnections: string[];
  connectOpen: boolean;
  toolsOpen: boolean;
  expandedGroups: string[];
  portDraft: string | null;
  draft: SetupDraft;
}

export const mcpModalController = defineController((ctx, props: MCPModalControllerProps) => {
  const coveredKey = coveredModalKey(props.modalId);
  const place = recallCoveredState<McpModalPlace>(coveredKey);
  const settingsSub = createQuery(ctx, mcpSettingsQuery, { key: () => [] as [] });
  /** What the sidecar has stored. The view reads `settings`, which lays a setup's draft on top. */
  const stored = computed<MCPSettings | undefined>(() => settingsSub.data.value);

  // Every engine's profiles, so a restricted scope can allow any.
  const connectionsSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] as [] });
  const resourcesSub = createQuery(ctx, cachedResourcesQuery, { key: () => [] as [] });
  // SQL databases from the catalog cache, so those rows open like MongoDB's.
  const sqlDatabasesSub = createQuery(ctx, cachedSqlDatabasesQuery, { key: () => [] as [] });

  const copiedField = signal<string | null>(null);
  const activeSnippet = signal(place?.activeSnippet ?? 'claude-code');
  const expandedScopeConnections = signal<string[]>(place?.expandedScopeConnections ?? []);

  /** The per-row tool counts. */
  const permissionTiersSub = createQuery(ctx, mcpPermissionTiersQuery, { key: () => [] as [] });
  const permissionTiers = computed(() => permissionTiersSub.data.value ?? []);

  // No token in the URL; each snippet places it.
  const serverUrl = computed(() => stored.value?.url ?? '');

  const snippets = computed<MCPSnippet[]>(() => {
    const current = stored.value;
    return current === undefined ? [] : buildSnippets(current.url, current.token);
  });

  /** The server is off: the modal is a setup, and its choices wait for Start. */
  const setupMode = computed(() => stored.value?.enabled === false);

  /** A setup's choices, unsaved. Empty once the server runs. */
  const draft = signal<SetupDraft>(place?.draft ?? {});
  /** Why the last Start failed, shown in the Start step; `null` before a try. */
  const startError = signal<string | null>(null);
  /** A Start in flight, so a second click sends nothing. */
  const starting = signal(false);

  /** Latches once the server was seen enabled, to tell a restart from a first run. */
  const seenRunning = signal(false);
  ctx.effect(() => {
    if (stored.value?.enabled !== true) return;
    seenRunning.set(true);
    // Started, here or from the footer: a draft from before would come back at the next stop.
    draft.set({});
    startError.set(null);
  });

  /**
   * The scope a setup opens on. A fresh install stores `{mode: 'all'}`, which would look chosen, so
   * it opens on Only selected with nothing ticked. Not after a restart this session: that would
   * turn a deliberate "all" into "nothing".
   */
  const setupScope = computed<MCPScope | undefined>(() => {
    const scope = stored.value?.scope;
    if (!scope || seenRunning.value) return scope;
    return scope.mode === 'all' && scope.connections.length === 0 ? denyAllMCPScope() : scope;
  });

  /** The stored settings, with a setup's draft on top: what Start would save. */
  const settings = computed<MCPSettings | undefined>(() => {
    const current = stored.value;
    if (!current || !setupMode.value) return current;
    return { ...current, scope: setupScope.value ?? current.scope, ...draft.value };
  });

  /**
   * The sidecar's rows, with a setup's draft switches on top. Read even when the server is off, so
   * the allowed tools are chosen before starting it.
   */
  const toolCategoriesSub = createQuery(ctx, mcpToolCategoriesQuery, { key: () => [] as [] });
  const toolCategories = computed(() => {
    const rows = toolCategoriesSub.data.value ?? [];
    const current = settings.value;
    if (!setupMode.value || !current) return rows;
    const groupsOff = new Set<string>(current.blockedCategories);
    const toolsOff = new Set(current.blockedTools);
    return rows.map((row) => ({
      ...row,
      blocked: groupsOff.has(row.category),
      tools: row.tools.map((tool) => ({ ...tool, blocked: toolsOff.has(tool.name) }))
    }));
  });
  /** Read from settings, so the notice names them with the Tools section closed. */
  const reviewTools = computed<MCPReviewTool[]>(() =>
    reviewToolsOf(settings.value?.toolsToReview ?? [], toolCategories.value)
  );

  /** The port, URL and snippets section. Closed by default; setup mode always shows it. */
  const connectOpen = signal(place?.connectOpen ?? false);

  /** The tool-group list, closed by default: blocking a group is the exception. */
  const toolsOpen = signal(place?.toolsOpen ?? false);
  const expandedGroups = signal<string[]>(place?.expandedGroups ?? []);

  /** The port box while edited, or `null`. A string: "" and "80" are half-typed, not ports. */
  const portDraft = signal<string | null>(place?.portDraft ?? null);

  ctx.onDispose(() =>
    rememberCoveredState(coveredKey, {
      activeSnippet: activeSnippet.peek(),
      expandedScopeConnections: expandedScopeConnections.peek(),
      connectOpen: connectOpen.peek(),
      toolsOpen: toolsOpen.peek(),
      expandedGroups: expandedGroups.peek(),
      portDraft: portDraft.peek(),
      draft: draft.peek()
    } satisfies McpModalPlace)
  );

  // No `onError` on any of these — see the header.
  const updateSettings = createMutation(ctx, {
    id: 'mcp.updateSettings',
    mutate: (vars: MCPSettingsWrite, { signal }) =>
      ctx.deps.trpc.mcp.updateSettings.mutate(vars, { signal }),
    /** Serial, so the next click reads the lists this write sends; an error rolls them back. */
    concurrency: 'serial',
    onMutate: (vars) => {
      const lists = {
        ...(vars.blockedTools ? { blockedTools: vars.blockedTools } : {}),
        ...(vars.toolsToReview ? { toolsToReview: vars.toolsToReview } : {})
      };
      const stored = bindFor(ctx.deps.trpc, mcpSettingsQuery);
      if (Object.keys(lists).length === 0 || !stored.peek()) return undefined;
      return stored.setData((prev) => Object.assign({}, prev, lists));
    }
  });

  const regenerateToken = createMutation(ctx, {
    id: 'mcp.regenerateToken',
    mutate: (_vars: undefined, { signal }) =>
      ctx.deps.trpc.mcp.regenerateToken.mutate(undefined, { signal })
  });

  /** The Retry of a server that could not start: the stored settings, started again. */
  const restartServer = createMutation(ctx, {
    id: 'mcp.restartServer',
    mutate: (_vars: undefined, { signal }) =>
      ctx.deps.trpc.mcp.restartServer.mutate(undefined, { signal })
  });
  /** A Retry is in flight: the button holds, so one click is one restart. */
  const retrying = signal(false);

  /** What a rejected MCP write has to say for itself. */
  const message = (error: unknown): string =>
    error instanceof Error ? error.message : 'Unknown error';

  async function writeSettings(vars: MCPSettingsWrite): Promise<void> {
    try {
      await updateSettings.run(vars);
      // One entry for the modal and the pill.
      await bindFor(ctx.deps.trpc, mcpSettingsQuery).invalidate();
    } catch (error) {
      // Put the switch back to what was stored.
      await bindFor(ctx.deps.trpc, mcpSettingsQuery).invalidate();
      ctx.deps.toast.error('Failed to save MCP settings', { detail: message(error) });
    }
  }

  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  ctx.onDispose(() => {
    if (copiedTimer !== undefined) clearTimeout(copiedTimer);
  });

  async function copyToClipboard(text: string, field: string): Promise<void> {
    try {
      await ctx.deps.clipboard.writeText(text);
    } catch {
      ctx.deps.toast.error('Failed to copy to clipboard');
      return;
    }
    copiedField.set(field);
    if (copiedTimer !== undefined) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => copiedField.set(null), COPIED_RESET_MS);
  }

  // These return their promise so tests can await the write.
  /** In setup, turning on is Start, so the draft goes with it. */
  async function handleToggleEnabled(): Promise<void> {
    const current = settings.value;
    if (!current) return;
    if (setupMode.peek()) return handleStartAccess();
    await writeSettings({ enabled: !current.enabled });
  }

  /** In setup a change joins the draft and nothing is written; `true` when it did. */
  function drafted(change: SetupDraft): boolean {
    if (!setupMode.peek()) return false;
    draft.update((current) => ({ ...current, ...change }));
    return true;
  }

  /**
   * One write starts the server with the setup's choices, so it never runs under the old ones. The
   * sidecar validates and stores them in one save before it starts the server. A failure leaves
   * the modal in setup with the draft, and says why in the Start step.
   */
  async function handleStartAccess(): Promise<void> {
    const current = settings.value;
    if (!current || !setupMode.peek() || starting.peek()) return;
    const known = new Map(
      scopeEditor.scopeRows.value.map((row) => [
        row.connectionId,
        row.databases.map((db) => db.name)
      ])
    );
    const { scope: _shown, ...choices } = draft.peek();
    starting.set(true);
    startError.set(null);
    try {
      await updateSettings.run({
        enabled: true,
        // The scope on screen, without a ticked database the tree no longer has.
        scope: pruneScopeToKnownDatabases(current.scope, known),
        ...choices
      });
    } catch (error) {
      startError.set(message(error));
      return;
    } finally {
      starting.set(false);
      // Both ways: the sidecar's answer is what the modal shows next.
      await bindFor(ctx.deps.trpc, mcpSettingsQuery).invalidate();
    }
    connectOpen.set(true);
  }

  /** Verbatim arguments or only their shape, from the next tool call on. */
  async function handleSetArgsMode(mode: MCPActivityArgsMode): Promise<void> {
    if (!settings.value) return;
    await writeSettings({ activityArgsMode: mode });
  }

  /** Not a permission: a gated query still opens its review tab. */
  async function handleToggleSkipQueryTabs(): Promise<void> {
    const current = settings.value;
    if (!current) return;
    await writeSettings({ skipQueryTabs: !current.skipQueryTabs });
  }

  /** Through `effectiveDecision`, so a per-tool override counts. */
  const queriesAlwaysAsk = computed(() => {
    const policy = settings.value?.toolPolicy;
    return policy ? effectiveDecision(policy, 'query_execute', 'database') === 'ask' : false;
  });

  /** AI Activity opens on top; this modal unmounts and returns with its draft (`McpModalPlace`). */
  function handleOpenLogs(): void {
    ctx.deps.modals.openRegistry('ai-activity', {});
  }

  /** Committed on blur, so `8080` is not refused at `8`; empty means no fixed port. */
  function handlePortChange(value: string): void {
    portDraft.set(value);
  }

  /** Out of range reverts the field and toasts why. */
  async function handlePortCommit(): Promise<void> {
    const draft = portDraft.peek();
    if (draft === null) return;
    portDraft.set(null);

    const current = settings.value;
    if (!current) return;

    const trimmed = draft.trim();
    const port = trimmed === '' ? null : Number.parseInt(trimmed, 10);
    if (port === current.port) return;

    if (port !== null && (!Number.isFinite(port) || port < MIN_PORT || port > MAX_PORT)) {
      ctx.deps.toast.error(`A port has to be between ${MIN_PORT} and ${MAX_PORT}.`);
      return;
    }

    await writeSettings({ port });
  }

  const toolPolicyActions = createToolPolicyActions(ctx, { settings, drafted, writeSettings });

  const scopeEditor = createScopeEditor(ctx, {
    settings,
    setupMode,
    expandedScopeConnections,
    catalog: () => ({
      profiles: connectionsSub.data.value ?? [],
      mongoResources: resourcesSub.data.value ?? [],
      sqlDatabases: sqlDatabasesSub.data.value ?? []
    }),
    drafted,
    writeSettings
  });

  async function handleRetryStart(): Promise<void> {
    if (retrying.peek()) return;
    retrying.set(true);
    try {
      await restartServer.run();
    } catch (error) {
      ctx.deps.toast.error('AI access could not start', { detail: message(error) });
    } finally {
      // The answer is the server as it is now, running or failed again with its reason.
      await bindFor(ctx.deps.trpc, mcpSettingsQuery).invalidate();
      retrying.set(false);
    }
  }

  async function handleRegenerateToken(): Promise<void> {
    try {
      await regenerateToken.run();
      await bindFor(ctx.deps.trpc, mcpSettingsQuery).invalidate();
    } catch (error) {
      ctx.deps.toast.error('Failed to regenerate the token', { detail: message(error) });
    }
  }

  return {
    isLoading: settingsSub.isLoading,
    /** Failed rather than absent, so nothing hangs on Loading. */
    settingsFailed: computed(
      () => settingsSub.error.value !== undefined && settingsSub.data.value === undefined
    ),
    toolCategoriesFailed: computed(() => toolCategoriesSub.error.value !== undefined),
    permissionTiersFailed: computed(() => permissionTiersSub.error.value !== undefined),
    settings,
    copiedField,
    copyToClipboard,
    openMigrationGuide: () => ctx.deps.opener.openUrl(MCP_MIGRATION_GUIDE_URL),
    activeSnippet,
    serverUrl,
    snippets,
    setupMode,
    startError,
    starting,
    ...scopeEditor,
    handleToggleEnabled,
    handleStartAccess,
    connectOpen,
    toggleConnectPanel: () => connectOpen.update((open) => !open),
    toolsOpen,
    toggleToolsPanel: () => toolsOpen.update((open) => !open),
    expandedGroups,
    toggleGroupExpanded: (category: string) =>
      expandedGroups.update((open) =>
        open.includes(category) ? open.filter((name) => name !== category) : [...open, category]
      ),
    toolCategories,
    permissionTiers,
    reviewTools,
    ...toolPolicyActions,
    /** Sorted, so unrelated writes do not reorder them. */
    toolOverrides: computed(() =>
      Object.entries(settings.value?.toolPolicy.toolOverrides ?? {})
        .map(([tool, decision]) => ({ tool, decision }))
        .sort((a, b) => a.tool.localeCompare(b.tool))
    ),
    handleSetArgsMode,
    handleToggleSkipQueryTabs,
    queriesAlwaysAsk,
    handleOpenLogs,
    /** What the port box shows: the draft while editing, else the stored value. */
    portValue: computed(() => portDraft.value ?? (settings.value?.port ?? '').toString()),
    handlePortChange,
    handlePortCommit,
    handleRegenerateToken,
    /** The server as the sidecar reports it; failed keeps `enabled`, the user's choice. */
    server: computed(() => settings.value?.server ?? null),
    retrying,
    handleRetryStart
  };
});

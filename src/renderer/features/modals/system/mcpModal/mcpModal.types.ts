/**
 * The view contract, stated explicitly.
 */

/**
 * Both are re-exported from the olas query that owns the read, which derives them from the
 * procedures' own output — the row types live in `src/sidecar/mcp/` and are not in `@shared`, so a
 * hand copy here would be a second source of truth.
 */
import type { MCPSettings } from '@renderer/data/queries/mcp';
import type { InputChangeEvent } from '@renderer/platform/viewTypes';
import type {
  MCPPermissionTier,
  MCPPermissionTierRow,
  MCPPolicyDecision
} from '@shared/mcp/mcpApprovals';
import type { MCPToolCategoryRow } from '@shared/mcp/mcpCategories';
import type { MCPConnectionScopeState } from '@shared/mcp/mcpScope';

/**
 * The three rows the Permissions section has a control for. Reads are never gated, so they have a
 * row and no dropdown.
 *
 * Re-exported rather than aliased: the rows ARE `MCPPermissionTier`. A type built as
 * `Exclude<MCPRiskClass, 'read'>` would make the section unsettable, because it would put a theme
 * and a dropped collection behind one switch.
 */
export type { MCPPermissionTier, MCPPermissionTierRow, MCPPolicyDecision, MCPSettings };

/** Summary (shape only) or the arguments verbatim. Mirrors the column's own enum. */
export type MCPActivityArgsMode = 'metadata' | 'summary' | 'full';

export interface MCPModalProps {
  onClose?: () => void;
}

export interface MCPModalControllerProps extends MCPModalProps {
  /** From the modal system's context; a controller cannot read it itself. */
  modalId: string;
}

/** One client's install instructions, ready to copy. */
export interface MCPSnippet {
  id: string;
  label: string;
  command: string;
  /**
   * Shown under the command when the client cannot carry the token in a header and the snippet
   * therefore puts it in the URL. Absent for every client that takes an `Authorization` header.
   */
  note?: string;
}

/**
 * One connection in the access picker. `state` is the parent checkbox's tri-state:
 * `all` = the whole connection (databases synced later included), `partial` = only
 * the databases marked `allowed`, `none` = out of scope.
 */
/**
 * A tool the upgrade's switch rewrite left off and marked for the user: it now does what several
 * 1.x tools did, and their switches disagreed.
 */
export interface MCPReviewTool {
  name: string;
  /** The 1.x tools it now includes: why it is marked. */
  includes: string[];
  /** One line saying what it does; empty for a tool the categories read has not named. */
  summary: string;
  /** Its group is switched off: Turn on frees the tool, and the group still refuses it. */
  groupOff: boolean;
}

export interface MCPScopeRow {
  connectionId: string;
  /** The connection's engine: a ClickHouse row says what its database allowlist holds. */
  providerId: string;
  name: string;
  /** The connection's own colour, as the sidebar shows it. */
  color: string | null;
  state: MCPConnectionScopeState;
  expanded: boolean;
  /** `label` is the name a row shows when it is not the name itself, such as Redis's "db0". */
  databases: Array<{ name: string; label?: string; allowed: boolean }>;
}

export interface MCPModalController {
  isLoading: boolean;
  settings: MCPSettings | undefined;

  /** Which field last got copied, for the two-second tick. */
  copiedField: string | null;
  copyToClipboard: (text: string, field: string) => void;
  /** Opens the site's guide for clients that move from the 1.x tool names. */
  openMigrationGuide: () => void;

  activeSnippet: string;
  setActiveSnippet: (id: string) => void;

  /** The bare endpoint — no token in it. The token is its own field in the modal. */
  serverUrl: string;
  snippets: MCPSnippet[];

  /**
   * The server is off, so the modal is a SETUP flow rather than a settings sheet: pick the
   * assistant, pick what it can reach, copy the configuration, then start it. False once the
   * server is running.
   */
  setupMode: boolean;
  /** Why the last Start failed, for the Start step; `null` before a try or after a success. */
  startError: string | null;
  /** A Start in flight: its button waits. */
  starting: boolean;

  /** `false` = every connection is reachable; `true` = only what `scopeRows` marks. */
  scopeRestricted: boolean;
  /** Limited to nothing: the server would start and the assistant would reach no connection. */
  scopeReachesNothing: boolean;
  scopeRows: MCPScopeRow[];

  handleToggleEnabled: () => void;
  /** Ends the setup flow: saves the setup's choices and starts the server in one write. */
  handleStartAccess: () => void;
  /**
   * Whether the wiring-up half (port, URL, snippets, token) is expanded while the server runs.
   * Closed by default — see the controller for why that is the change that shortened the modal.
   */
  connectOpen: boolean;
  toggleConnectPanel: () => void;
  /** Whether the tool-group list is showing at all. Closed by default — see the controller. */
  toolsOpen: boolean;
  toggleToolsPanel: () => void;
  /** Which group rows have their sentence open. Collapsed, a row is one scannable line. */
  expandedGroups: string[];
  toggleGroupExpanded: (category: string) => void;

  /**
   * The tool switchboard — one row per category, as the sidecar computes it from the real tool
   * map. Empty until the read lands.
   */
  toolCategories: readonly MCPToolCategoryRow[];
  /** How many tools each Permissions row governs, server-computed. Empty until the read lands. */
  permissionTiers: MCPPermissionTierRow[];
  /** Blocks or unblocks one category. A no-op for `essentials` and `meta`. */
  handleToggleCategoryBlocked: (category: string) => void;
  /** Blocks or unblocks one TOOL, inside a group that stays available. */
  handleToggleToolBlocked: (tool: string) => void;
  /** The tools marked for a decision; empty when none is. */
  reviewTools: readonly MCPReviewTool[];
  /** Switches a marked tool on and clears its mark, in one write. */
  handleTurnOnReviewedTool: (tool: string) => void;
  /** Keeps a marked tool off and clears its mark. */
  handleKeepOffReviewedTool: (tool: string) => void;
  /** Writes one row of `toolPolicy`, leaving the other rows and the overrides alone. */
  handleSetPolicy: (tier: MCPPermissionTier, decision: MCPPolicyDecision) => void;
  /**
   * One tool's own answer, ahead of the row that governs it. `null` removes the exception, which
   * puts the tool back to FOLLOWING its row rather than pinning it to the row's current value.
   */
  handleSetToolOverride: (tool: string, decision: MCPPolicyDecision | null) => void;
  /** Every tool back to following its row. */
  handleClearToolOverrides: () => void;
  /**
   * The exceptions in force, by name. The control that writes one is in the Tools section two
   * levels of disclosure in, so the section that states the rule states these underneath it.
   */
  toolOverrides: readonly { tool: string; decision: MCPPolicyDecision }[];
  handleSetArgsMode: (mode: MCPActivityArgsMode) => void;
  /**
   * Whether an assistant's queries run with no tab at all. It removes the tab and never a gate —
   * a query the policy sends to Ask first, and a destructive one aimed at write-protected scope,
   * both still open their review tab.
   */
  handleToggleSkipQueryTabs: () => void;
  /**
   * Every query is gated anyway, so the switch above cannot bite yet. Derived from the policy
   * through `effectiveDecision`, so an `query_execute` override is accounted for.
   */
  queriesAlwaysAsk: boolean;
  /** Opens the AI Activity window on top of this one. */
  handleOpenLogs: () => void;
  /** A read that FAILED, as distinct from one that has not arrived. See the controller. */
  settingsFailed: boolean;
  toolCategoriesFailed: boolean;
  permissionTiersFailed: boolean;
  /** What the port box shows — the draft while editing, else the stored value. */
  portValue: string;
  /** Takes the change event: the bridge unwraps it before the controller. */
  handlePortChange: (e: InputChangeEvent) => void;
  /** Blur or Enter. Commits the draft, or reverts and says why if it is out of range. */
  handlePortCommit: () => void;
  handleToggleScopeRestricted: () => void;
  handleToggleConnectionScope: (connectionId: string) => void;
  handleToggleDatabaseScope: (connectionId: string, dbName: string) => void;
  toggleScopeConnectionExpanded: (connectionId: string) => void;
  handleRegenerateToken: () => void;
  /** The server as the sidecar reports it, or null before the first read. */
  server: MCPSettings['server'] | null;
  /** A Retry is in flight. */
  retrying: boolean;
  /** Starts the server again with the stored settings. */
  handleRetryStart: () => void;
}

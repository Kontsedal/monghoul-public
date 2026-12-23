/**
 * What each Permissions row is called and what it governs. Rows keyed on the risk class alone
 * cannot be set well: `theme_delete` and a query with `drop` are both `destructive`, so one switch
 * would cover a colour scheme and production data. Crossing reversibility with whose data it is
 * (`sidecar/mcp/toolInfo/toolTouches.ts`) gives three rows that form a ladder of stakes. The counts come from
 * `mcp.listPermissionTiers`, computed from the real maps.
 */

import type { MCPPermissionTier } from '@shared/mcp/mcpApprovals';

export interface PermissionTierCopy {
  /** The row label. Plain, and specific enough to answer without the description. */
  label: string;
  /** What is in the row — examples a user recognises, never tool names. */
  description: string;
}

export const PERMISSION_TIER_COPY = {
  workspace: {
    label: 'Changing the workspace',
    description:
      'Opening and closing tabs, splitting panels, moving windows, organising the sidebar, saving themes and charts. All of it can be put back.'
  },
  appDelete: {
    label: 'Deleting things in Monghoul',
    description:
      'A saved query, a custom theme, a sidebar folder, the operation log. Gone for good — but nothing in any database is touched.'
  },
  database: {
    label: 'Reaching your databases',
    description:
      'Running a query, copying a MongoDB collection or database, saving or deleting a connection, cancelling work in progress. This is the row that matters.'
  }
} satisfies Record<MCPPermissionTier, PermissionTierCopy>;

/** Never gated, and it has no dropdown — but the row renders, so the reason is on screen. */
export const READ_TIER_COPY: PermissionTierCopy = {
  label: 'Looking at things',
  description:
    'Browsing, listing, reading the structure of a table or a collection. Never asks — what an assistant can see is bounded by the access scope above instead.'
};

export function permissionTierCopy(tier: MCPPermissionTier): PermissionTierCopy {
  return PERMISSION_TIER_COPY[tier];
}

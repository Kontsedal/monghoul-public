import { describe, expect, it } from 'bun:test';
import {
  effectiveDecision,
  type MCPPermissionTier,
  type MCPToolPolicy,
  permissionTier
} from '@shared/mcp/mcpApprovals';
import { TOOL_RISK } from '@sidecar/mcp/toolInfo/toolRisk';
import { TOOL_TOUCHES, tierOf, touchesOf } from '@sidecar/mcp/toolInfo/toolTouches';

/** The map read by a name known only at run time. */
const TOOL_RISK_BY_NAME: Readonly<Record<string, string | undefined>> = TOOL_RISK;
/** The map read by a name known only at run time. */
const TOOL_TOUCHES_BY_NAME: Readonly<Record<string, string | undefined>> = TOOL_TOUCHES;

/**
 * The second axis, and the permission rows it produces.
 *
 * `toolRisk.unit.test.ts` proves `TOOL_RISK` covers exactly what the server registers, so this one is
 * checked against `TOOL_RISK` rather than booting a second server. What it has to hold is the
 * pairing: the two maps must describe the same set of tools, and the row each tool lands in must
 * not move. The counts are pinned for the same reason the risk split is: they are the numbers on
 * the Permissions rows, and moving one silently changes what a user is asked about.
 */

const gated = Object.keys(TOOL_RISK).filter((tool) => TOOL_RISK_BY_NAME[tool] !== 'read');
const inTier = (tier: MCPPermissionTier) => gated.filter((tool) => tierOf(tool) === tier).sort();

describe('TOOL_TOUCHES', () => {
  describe('drift against the risk map', () => {
    it('places every tool that has a risk class', () => {
      const missing = Object.keys(TOOL_RISK)
        .filter((tool) => !TOOL_TOUCHES_BY_NAME[tool])
        .sort();

      expect(missing, `MCP tools with no side: ${missing.join(', ')}`).toEqual([]);
    });

    it('places no tool the risk map does not know', () => {
      const stale = Object.keys(TOOL_TOUCHES)
        .filter((tool) => !TOOL_RISK_BY_NAME[tool])
        .sort();

      expect(stale, `stale TOOL_TOUCHES entries: ${stale.join(', ')}`).toEqual([]);
    });

    it('covers exactly the same surface, name for name', () => {
      expect(Object.keys(TOOL_TOUCHES).sort()).toEqual(Object.keys(TOOL_RISK).sort());
    });

    it('assigns only sides in the union', () => {
      const unknown = Object.values(TOOL_TOUCHES).filter(
        (side) => side !== 'monghoul' && side !== 'database'
      );

      expect(unknown).toEqual([]);
    });
  });

  describe('the rows a user is shown', () => {
    it('keeps the split at 43 workspace / 4 deletions / 7 database', () => {
      // The workspace row holds the map open and set_verdict tools of every engine: they write only
      // Monghoul's own map.
      expect(inTier('workspace')).toHaveLength(43);
      expect(inTier('appDelete')).toHaveLength(4);
      expect(inTier('database')).toHaveLength(7);
      // Every gated tool lands in exactly one row.
      expect(inTier('workspace').length + inTier('appDelete').length + inTier('database').length) //
        .toBe(gated.length);
    });

    /**
     * The four that are permanent AND local, so a user who does not want to be interrupted about
     * them can say so without also handing over `mongodb_database_copy`.
     */
    it('names exactly the four permanent things that never leave Monghoul', () => {
      expect(inTier('appDelete')).toEqual([
        'activity_clear',
        'favorite_remove',
        'sidebar_node_remove',
        'theme_delete'
      ]);
    });

    /** The row that matters. Two of these are `write` — see the module header for why. */
    it('names exactly the seven that reach a server', () => {
      expect(inTier('database')).toEqual([
        'mongodb_collection_copy',
        'mongodb_database_copy',
        'operation_cancel',
        'profile_create',
        'profile_delete',
        'profile_test',
        'query_execute'
      ]);
    });

    it('gives a read no row at all', () => {
      expect(tierOf('profile_list')).toBeNull();
      expect(tierOf('mongodb_schema_analyze')).toBeNull();
      expect(tierOf('mongodb_replica_status')).toBeNull();
    });
  });

  describe('permissionTier', () => {
    it('sends anything touching a database to that row, whatever its class', () => {
      expect(permissionTier('write', 'database')).toBe('database');
      expect(permissionTier('destructive', 'database')).toBe('database');
    });

    it('splits Monghoul-side tools on whether they can be undone', () => {
      expect(permissionTier('write', 'monghoul')).toBe('workspace');
      expect(permissionTier('destructive', 'monghoul')).toBe('appDelete');
    });

    it('never gives a read a row', () => {
      expect(permissionTier('read', 'monghoul')).toBeNull();
      expect(permissionTier('read', 'database')).toBeNull();
    });
  });

  describe('touchesOf', () => {
    /** Fails CLOSED, like `riskOf`: an unplaced tool goes to the strictest row. */
    it('answers database for a tool nobody placed', () => {
      expect(touchesOf('never_registered')).toBe('database');
      expect(tierOf('never_registered')).toBe('database');
    });
  });

  describe('effectiveDecision precedence', () => {
    const askEverything: MCPToolPolicy = {
      workspace: 'ask',
      appDelete: 'ask',
      database: 'ask'
    };
    const defaults: MCPToolPolicy = { workspace: 'allow', appDelete: 'ask', database: 'ask' };

    it('never gates a read, whatever the policy says', () => {
      expect(effectiveDecision(askEverything, 'profile_list', null)).toBe('allow');
    });

    it('falls back to the row policy with no override', () => {
      expect(
        effectiveDecision(defaults, 'mongodb_database_copy', tierOf('mongodb_database_copy'))
      ).toBe('ask');
      expect(effectiveDecision(defaults, 'workspace_open', tierOf('workspace_open'))).toBe('allow');
    });

    /**
     * The whole point of the split, stated as a test: silencing the local deletions leaves the
     * database row exactly where it was.
     */
    it('lets the two permanent rows be answered independently', () => {
      const quietLocally: MCPToolPolicy = {
        workspace: 'allow',
        appDelete: 'allow',
        database: 'ask'
      };

      expect(effectiveDecision(quietLocally, 'theme_delete', tierOf('theme_delete'))).toBe('allow');
      expect(effectiveDecision(quietLocally, 'activity_clear', tierOf('activity_clear'))).toBe(
        'allow'
      );
      expect(
        effectiveDecision(quietLocally, 'mongodb_database_copy', tierOf('mongodb_database_copy'))
      ).toBe('ask');
      expect(effectiveDecision(quietLocally, 'query_execute', tierOf('query_execute'))).toBe('ask');
    });

    it('lets a per-tool override beat its row, in both directions', () => {
      const policy: MCPToolPolicy = {
        ...defaults,
        toolOverrides: { toast_show: 'ask', mongodb_database_copy: 'allow' }
      };

      expect(effectiveDecision(policy, 'toast_show', tierOf('toast_show'))).toBe('ask');
      expect(
        effectiveDecision(policy, 'mongodb_database_copy', tierOf('mongodb_database_copy'))
      ).toBe('allow');
    });

    /** An override on a read is dead text: reads are answered before the map is consulted. */
    it('does not let an override gate a read', () => {
      const policy: MCPToolPolicy = { ...defaults, toolOverrides: { tab_get: 'ask' } };

      expect(effectiveDecision(policy, 'tab_get', tierOf('tab_get'))).toBe('allow');
    });
  });
});

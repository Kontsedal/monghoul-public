import { beforeEach, describe, expect, it } from 'bun:test';
import { TOOL_CATEGORIES_LIST } from '@shared/mcp/mcpCategories';
import { TOOL_CATEGORIES } from '@sidecar/mcp/toolInfo/toolCategories';
import { TOOL_RISK } from '@sidecar/mcp/toolInfo/toolRisk';
import { tierOf } from '@sidecar/mcp/toolInfo/toolTouches';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/** The map read by a name known only at run time (`TOOL_RISK` is typed by `ToolName`). */
const TOOL_RISK_BY_NAME: Readonly<Record<string, string | undefined>> = TOOL_RISK;

/**
 * The two reads AI Access is built from: `mcp.listToolCategories` and `mcp.listPermissionTiers`.
 *
 * `toolCategories.unit.test.ts` and `toolRisk.unit.test.ts` pin the maps either side, and
 * `mcpModal.view.client.test.tsx` pins the CONSUMER against a hand-written fixture. These cases pin the
 * builders in the middle, which cross the maps against the two block lists and sort the result.
 *
 * What these cases pin is what the maps cannot: the CROSS. A row's `tools` array against its own
 * `toolCount`, the sort, and above all the block lists, where a wrong `has()` silently reports
 * everything as reachable, which is the failure the switchboard exists to make visible.
 */
describe('mcp.listToolCategories', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp(`mcp-catalog-${Math.random().toString(36).slice(2, 8)}`);
  });

  it('lists every category in declaration order, and no others', async () => {
    const rows = await app.caller.mcp.listToolCategories();

    // Declaration order, not `Object.entries`' walk: the list reads the way the categories were
    // designed, and a user scanning it twice should find a group in the same place.
    expect(rows.map((row) => row.category)).toEqual([...TOOL_CATEGORIES_LIST]);
  });

  it('counts every tool the category map holds', async () => {
    const rows = await app.caller.mcp.listToolCategories();

    const expected = new Map<string, number>();
    for (const category of Object.values(TOOL_CATEGORIES)) {
      expected.set(category, (expected.get(category) ?? 0) + 1);
    }

    for (const row of rows) expect(row.toolCount).toBe(expected.get(row.category) ?? 0);
    expect(rows.reduce((sum, row) => sum + row.toolCount, 0)).toBe(
      Object.keys(TOOL_CATEGORIES).length
    );
  });

  /**
   * The invariant the builder was written for: the names and the count come from ONE walk, so a
   * group can never list a different number of tools than it claims to hold. It holds today
   * because every tool in `TOOL_CATEGORIES` also has a `TOOL_RISK` entry — which `toolRisk.unit.test.ts`
   * proves — so this is the assertion that would fail if that stopped being true.
   */
  it('lists as many tools as it counts', async () => {
    const rows = await app.caller.mcp.listToolCategories();

    for (const row of rows) expect(row.tools).toHaveLength(row.toolCount);
  });

  it('gives every listed tool a risk and a sentence', async () => {
    const rows = await app.caller.mcp.listToolCategories();

    for (const row of rows) {
      for (const tool of row.tools) {
        expect(tool.risk, tool.name).toBe(TOOL_RISK_BY_NAME[tool.name] as never);
        // The empty string is the fallback, and an empty one on screen is a blank row where a
        // description should be. `toolSummaries.unit.test.ts` proves the map is complete; this proves
        // the query is reading it.
        expect(tool.summary, tool.name).not.toBe('');
      }
    }
  });

  /**
   * Which Permissions row governs each tool, which is what lets the switchboard show what a tool
   * INHERITS beside the dropdown that overrides it. Crossed server-side from `TOOL_RISK` and
   * `TOOL_TOUCHES`, so this asserts the query is reading the same crossing the gate enforces —
   * a renderer copy of it is exactly the second answer this field exists to prevent.
   */
  it('names the permission row that governs each tool', async () => {
    const rows = await app.caller.mcp.listToolCategories();

    let reads = 0;
    let gated = 0;
    for (const row of rows) {
      for (const tool of row.tools) {
        expect(tool.tier, tool.name).toBe(tierOf(tool.name) as never);
        if (tool.risk === 'read') {
          // Never gated, so there is nothing to override and the row renders no control.
          expect(tool.tier, tool.name).toBeNull();
          reads += 1;
        } else {
          expect(tool.tier, tool.name).not.toBeNull();
          gated += 1;
        }
      }
    }
    // Both arms actually exercised — an all-null answer would satisfy the loop above otherwise.
    expect(reads).toBeGreaterThan(0);
    expect(gated).toBeGreaterThan(0);
  });

  /** Most dangerous first, then alphabetical — the order the user reads a group in. */
  it('sorts each group by risk, then by name', async () => {
    const rank = { destructive: 0, write: 1, read: 2 } as const;
    const rows = await app.caller.mcp.listToolCategories();

    for (const row of rows) {
      const keys = row.tools.map((tool) => `${rank[tool.risk]}:${tool.name}`);
      expect(keys, row.category).toEqual([...keys].sort());
    }
  });

  it('reports nothing blocked on a fresh installation', async () => {
    const rows = await app.caller.mcp.listToolCategories();

    expect(rows.some((row) => row.blocked)).toBe(false);
    expect(rows.flatMap((row) => row.tools).some((tool) => tool.blocked)).toBe(false);
  });

  it('marks a blocked category, and only that one', async () => {
    await app.caller.mcp.updateSettings({ blockedCategories: ['themes'] });
    const rows = await app.caller.mcp.listToolCategories();

    expect(rows.filter((row) => row.blocked).map((row) => row.category)).toEqual(['themes']);
  });

  /**
   * The half that was newest and least proved. A per-tool block has to surface on the TOOL, not
   * on its group — the group stays reachable, which is the whole point of the finer switch.
   */
  it('marks a blocked tool without blocking its group', async () => {
    await app.caller.mcp.updateSettings({ blockedTools: ['theme_delete'] });
    const rows = await app.caller.mcp.listToolCategories();

    const themes = rows.find((row) => row.category === 'themes');
    expect(themes?.blocked).toBe(false);
    expect(themes?.tools.find((tool) => tool.name === 'theme_delete')?.blocked).toBe(true);
    expect(themes?.tools.filter((tool) => tool.blocked)).toHaveLength(1);
  });

  /**
   * Each flag is its own switch's state, not whether the tool can be reached: a tool in a blocked
   * group shows its own switch on, so unblocking the group restores it as it was.
   */
  it('shows a tool of a blocked group with its own switch on', async () => {
    await app.caller.mcp.updateSettings({ blockedCategories: ['themes'] });
    const rows = await app.caller.mcp.listToolCategories();

    const themes = rows.find((row) => row.category === 'themes');
    expect(themes?.blocked).toBe(true);
    expect(themes?.tools.some((tool) => tool.blocked)).toBe(false);
  });

  /** Essentials and meta cannot be switched off, and the row has to say so rather than 403 later. */
  it('says which categories cannot be blocked', async () => {
    const rows = await app.caller.mcp.listToolCategories();
    const unblockable = rows.filter((row) => !row.blockable).map((row) => row.category);

    expect(unblockable.sort()).toEqual(['essentials', 'meta']);
  });
});

describe('mcp.listPermissionTiers', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp(`mcp-tiers-${Math.random().toString(36).slice(2, 8)}`);
  });

  it('returns the three tiers, in order', async () => {
    const rows = await app.caller.mcp.listPermissionTiers();

    expect(rows.map((row) => row.tier)).toEqual(['workspace', 'appDelete', 'database']);
  });

  it('counts every gateable tool exactly once, across the three', async () => {
    const rows = await app.caller.mcp.listPermissionTiers();

    const gateable = Object.keys(TOOL_RISK).filter((tool) => tierOf(tool) !== null);
    expect(rows.reduce((sum, row) => sum + row.toolCount, 0)).toBe(gateable.length);
  });

  /**
   * REACHABLE tools, not every tool the tier governs. The switchboard sits directly below these
   * rows on one screen: switching a group off and finding the number above it unchanged reads as
   * the setting not having taken.
   */
  it('stops counting a tool whose category is blocked', async () => {
    const before = await app.caller.mcp.listPermissionTiers();
    const appDeleteBefore = before.find((row) => row.tier === 'appDelete')?.toolCount ?? 0;

    // `themes` holds `theme_delete`, which is the appDelete tier's.
    await app.caller.mcp.updateSettings({ blockedCategories: ['themes'] });
    const after = await app.caller.mcp.listPermissionTiers();

    expect(after.find((row) => row.tier === 'appDelete')?.toolCount).toBeLessThan(appDeleteBefore);
  });

  it('stops counting a single blocked tool too', async () => {
    const before = await app.caller.mcp.listPermissionTiers();
    const databaseBefore = before.find((row) => row.tier === 'database')?.toolCount ?? 0;

    await app.caller.mcp.updateSettings({ blockedTools: ['mongodb_database_copy'] });
    const after = await app.caller.mcp.listPermissionTiers();

    expect(after.find((row) => row.tier === 'database')?.toolCount).toBe(databaseBefore - 1);
  });
});

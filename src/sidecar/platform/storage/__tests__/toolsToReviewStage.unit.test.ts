import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { V1_TOOL_MAP } from '@shared/mcp/mcpToolNames';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import {
  mcpToolsToReviewStage,
  rewriteSwitches
} from '@sidecar/platform/storage/stages/mcpToolsToReview';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The saved AI Access switches move to the v2 names: a rename keeps the block, a mixed merge
 * stays off and marked, an override never loosens, and a repeat changes nothing.
 */

const rewrite = (blockedTools: unknown, toolPolicy: unknown = null, reviewModeEnabled = false) =>
  rewriteSwitches({ blockedTools, toolPolicy, reviewModeEnabled });

const POLICY = { workspace: 'allow', appDelete: 'ask', database: 'ask' };

describe('rewriteSwitches: blocked tools', () => {
  it('moves a renamed tool to its v2 name, still off and not marked', () => {
    const out = rewrite(['delete_theme']);
    expect(out.blockedTools).toEqual(['theme_delete']);
    expect(out.toolsToReview).toEqual([]);
  });

  it('keeps a merge with every source off off, and does not mark it', () => {
    const out = rewrite(['pin_collection', 'unpin_collection']);
    expect(out.blockedTools).toEqual(['pin_set']);
    expect(out.toolsToReview).toEqual([]);
  });

  it('keeps a merge with mixed sources off, and marks it for review', () => {
    const out = rewrite(['pin_collection']);
    expect(out.blockedTools).toEqual(['pin_set']);
    expect(out.toolsToReview).toEqual(['pin_set']);
  });

  it('carries get_tab_result to both of its v2 tools', () => {
    const out = rewrite(['get_tab_result']);
    expect(out.blockedTools.sort()).toEqual(['operation_get', 'result_get']);
    // operation_get also carries check_approval, which stayed on: mixed.
    expect(out.toolsToReview).toEqual(['operation_get']);
  });

  it('keeps a name that is not a v1 tool as it is', () => {
    const out = rewrite(['theme_delete', 'no_such_tool', 'delete_theme']);
    expect(out.blockedTools).toEqual(['theme_delete', 'no_such_tool']);
  });

  it('changes nothing on a second run', () => {
    const first = rewrite(['pin_collection', 'delete_theme', 'expand_in_sidebar']);
    const second = rewrite(first.blockedTools);
    expect(second.blockedTools).toEqual(first.blockedTools);
    expect(second.toolsToReview).toEqual([]);
    expect(second.counts.blockedV1).toBe(0);
  });

  it('reads a damaged list as nothing blocked', () => {
    expect(rewrite('not a list').blockedTools).toEqual([]);
    expect(rewrite([1, null, '']).blockedTools).toEqual([]);
  });

  it('never switches on a v2 tool any of whose v1 sources was off', () => {
    for (const [v1, v2s] of Object.entries(V1_TOOL_MAP)) {
      const out = rewrite([v1]);
      for (const v2 of v2s) expect(out.blockedTools, v1).toContain(v2);
    }
  });
});

describe('rewriteSwitches: tool overrides', () => {
  const overridesOf = (toolOverrides: Record<string, string>, policy = POLICY, review = false) =>
    rewrite([], { ...policy, toolOverrides }, review).toolPolicy?.['toolOverrides'];

  it('moves a renamed tool’s override to its v2 name', () => {
    expect(overridesOf({ clear_operation_logs: 'allow' })).toEqual({ activity_clear: 'allow' });
  });

  it('keeps an override every source of a merge shares', () => {
    expect(overridesOf({ pin_collection: 'ask', unpin_collection: 'ask' })).toEqual({
      pin_set: 'ask'
    });
  });

  it('asks when any source of a merge would ask, so no override loosens', () => {
    // pin_collection asked; unpin_collection had none and its tier allowed.
    expect(overridesOf({ pin_collection: 'ask' })).toEqual({ pin_set: 'ask' });
    // unpin_collection had none, but the workspace tier asks: still ask.
    expect(overridesOf({ pin_collection: 'allow' }, { ...POLICY, workspace: 'ask' })).toEqual({
      pin_set: 'ask'
    });
  });

  it('pins nothing when no source of a mixed merge would ask', () => {
    expect(overridesOf({ pin_collection: 'allow' })).toEqual({});
  });

  it('reads the tiers of a 1.10.0 policy and of the review-mode switch', () => {
    const legacy = { write: 'ask', destructive: 'ask' };
    expect(overridesOf({ pin_collection: 'allow' }, legacy as never)).toEqual({ pin_set: 'ask' });
    // An unreadable policy falls back to review mode; on, the permanent rows ask.
    const out = rewrite([], { toolOverrides: { cancel_task: 'allow' } }, true);
    expect(out.toolPolicy?.['toolOverrides']).toEqual({ operation_cancel: 'allow' });
  });

  it('keeps the stored tiers and any override of a v2 or unknown name', () => {
    const policy = rewrite([], {
      ...POLICY,
      toolOverrides: { delete_theme: 'allow', theme_get: 'ask' }
    }).toolPolicy;
    expect(policy).toEqual({
      ...POLICY,
      toolOverrides: { theme_get: 'ask', theme_delete: 'allow' }
    });
  });

  it('leaves a policy with no v1 override as it is', () => {
    expect(
      rewrite([], { ...POLICY, toolOverrides: { theme_get: 'ask' } }).toolPolicy
    ).toBeUndefined();
    expect(rewrite([], POLICY).toolPolicy).toBeUndefined();
    expect(rewrite([], null).toolPolicy).toBeUndefined();
  });
});

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string }[];
};
const ALL = manifest.fixtures.map((f) => f.file);
const STAGE_ID = mcpToolsToReviewStage.id;
const INDEX = STAGES.findIndex((stage) => stage.id === STAGE_ID);

function load(fixture: string): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return sqlite;
}

const run = (sqlite: Database, stages: readonly MigrationStage[]) =>
  runStages(sqlite, {
    stages,
    appVersion: '2.0.0-test',
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

describe('m07-mcp-tools-to-review on the v1 fixtures', () => {
  it('is stage 9', () => {
    expect(INDEX).toBe(8);
  });

  for (const fixture of ALL) {
    it(`${fixture}: adds the column and rewrites only the switches`, () => {
      const sqlite = load(fixture);
      run(sqlite, STAGES.slice(0, INDEX));
      const before = sqlite.query('SELECT * FROM mcp_settings').all() as Record<string, unknown>[];

      expect(run(sqlite, STAGES.slice(0, INDEX + 1))).toEqual([STAGE_ID]);

      const after = sqlite.query('SELECT * FROM mcp_settings').all() as Record<string, unknown>[];
      expect(after).toHaveLength(before.length);
      for (const [i, row] of after.entries()) {
        const old = before[i] as Record<string, unknown>;
        // Every column but the three switches is as it was.
        for (const key of Object.keys(old)) {
          if (['blocked_tools', 'tool_policy'].includes(key)) continue;
          expect(row[key], key).toEqual(old[key]);
        }
      }
      sqlite.close();
    });
  }

  it('rewrites the seeded switches: the block and the override move, the category stays', () => {
    // The 1.14.1 store has the switches seeded (`v1StoreChild.ts`); 1.4.19 predates them.
    const fixture = 'seeded/v1.14.1-legacy.sql';
    const sqlite = load(fixture);
    run(sqlite, STAGES.slice(0, INDEX + 1));
    const row = sqlite
      .query(
        'SELECT blocked_tools, blocked_categories, tool_policy, tools_to_review FROM mcp_settings'
      )
      .get() as Record<string, string>;
    expect(JSON.parse(row['blocked_tools'] as string)).toEqual(['profile_delete']);
    expect(JSON.parse(row['blocked_categories'] as string)).toEqual(['clone-data']);
    expect(JSON.parse(row['tool_policy'] as string).toolOverrides).toEqual({
      activity_clear: 'allow'
    });
    expect(JSON.parse(row['tools_to_review'] as string)).toEqual([]);
    const ledger = readLedger(sqlite)?.find((entry) => entry.stageId === STAGE_ID);
    expect(JSON.parse(ledger?.details ?? '{}')).toEqual({
      rows: 1,
      blockedV1: 1,
      marked: 0,
      overrides: 1
    });
    // A later start runs only the stages after this one, never this one again.
    expect(run(sqlite, STAGES)).toEqual(STAGES.slice(INDEX + 1).map((stage) => stage.id));
    sqlite.close();
  });
});
